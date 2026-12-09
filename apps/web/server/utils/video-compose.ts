import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { ffmpegBinary, ffprobeBinary } from './media-binaries'

const run = promisify(execFile)
const MAX_FINAL_VIDEO_BYTES = 50 * 1024 * 1024 // Smallest current video delivery limit (TikTok).

type VideoInfo = { width: number; height: number; duration: number }

async function probe(path: string): Promise<VideoInfo> {
  const { stdout } = await run(ffprobeBinary(), [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration',
    '-of', 'json', path,
  ], { timeout: 15_000, maxBuffer: 1024 * 1024 })
  const parsed = JSON.parse(stdout) as { streams?: Array<{ width?: number; height?: number }>; format?: { duration?: string } }
  const width = parsed.streams?.[0]?.width || 0
  const height = parsed.streams?.[0]?.height || 0
  const duration = Number(parsed.format?.duration)
  if (!width || !height || !Number.isFinite(duration) || duration <= 0)
    throw new Error('Invalid video stream or duration')
  return { width, height, duration }
}

/**
 * A finished video brought to another canvas without cutting or stretching
 * it: the whole clip is scaled to fit and set over a blurred, darkened fill
 * of itself. Used only when a file reaches publishing in the wrong shape.
 */
export async function conformVideoToCanvas(video: Buffer, size: { width: number; height: number }) {
  const directory = await mkdtemp(join(tmpdir(), 'rrit-conform-'))
  try {
    const inputPath = join(directory, 'input.mp4')
    const outputPath = join(directory, 'conformed.mp4')
    await writeFile(inputPath, video)
    const { width, height } = size
    await run(ffmpegBinary(), [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', inputPath,
      '-filter_complex',
      `[0:v]split[fill][subject];`
        + `[fill]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=${Math.round(width / 40)}:2,eq=brightness=-0.22[blurred];`
        + `[subject]scale=${width}:${height}:force_original_aspect_ratio=decrease[fitted];`
        + `[blurred][fitted]overlay=x=(W-w)/2:y=(H-h)/2,setsar=1,format=yuv420p[out]`,
      '-map', '[out]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outputPath,
    ], { timeout: 180_000, maxBuffer: 2 * 1024 * 1024 })
    return await readFile(outputPath)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** A clip's real frame size and length, read from the file itself. */
export async function videoInfo(video: Buffer) {
  const directory = await mkdtemp(join(tmpdir(), 'rrit-probe-'))
  try {
    const path = join(directory, 'clip.mp4')
    await writeFile(path, video)
    return await probe(path)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** How long a clip runs, in seconds. */
export async function videoDuration(video: Buffer) {
  return (await videoInfo(video)).duration
}

/**
 * The very last frame of a clip at the given size, so the next shot can start
 * exactly where this one ended.
 */
export async function extractLastFrame(video: Buffer, size: { width: number; height: number }) {
  const directory = await mkdtemp(join(tmpdir(), 'rrit-last-'))
  try {
    const videoPath = join(directory, 'clip.mp4')
    const framePath = join(directory, 'last.jpg')
    await writeFile(videoPath, video)
    await run(ffmpegBinary(), [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-sseof', '-0.1', '-i', videoPath, '-update', '1', '-q:v', '2',
      '-vf', `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase,crop=${size.width}:${size.height},setsar=1`,
      framePath,
    ], { timeout: 30_000, maxBuffer: 1024 * 1024 })
    return await readFile(framePath)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * Joins the shots of a video into one clip, each blending into the next over
 * `crossfadeSeconds`. Every shot is brought to the same size and frame rate
 * first, without stretching, so shots a model returned at slightly different
 * sizes still join cleanly.
 */
export async function joinClips(clips: Buffer[], size: { width: number; height: number }, crossfadeSeconds: number) {
  if (clips.length === 1) return clips[0]!
  const directory = await mkdtemp(join(tmpdir(), 'rrit-join-'))
  try {
    const paths = clips.map((_, index) => join(directory, `shot-${index}.mp4`))
    await Promise.all(clips.map((clip, index) => writeFile(paths[index]!, clip)))
    const durations = (await Promise.all(paths.map(probe))).map((info) => info.duration)
    const fade = Math.max(0, Math.min(crossfadeSeconds, ...durations.map((value) => value / 2)))
    const normalized = paths
      .map((_, index) => `[${index}:v]fps=30,scale=${size.width}:${size.height}:force_original_aspect_ratio=increase,crop=${size.width}:${size.height},setsar=1,format=yuv420p,settb=AVTB[s${index}];`)
      .join('')
    let elapsed = durations[0]!
    let previous = 's0'
    const joins = durations.slice(1).map((duration, index) => {
      const offset = elapsed - fade
      elapsed += duration - fade
      const label = `j${index + 1}`
      const step = `[${previous}][s${index + 1}]xfade=transition=fade:duration=${fade}:offset=${offset.toFixed(3)}[${label}];`
      previous = label
      return step
    }).join('')
    const outputPath = join(directory, 'joined.mp4')
    await run(ffmpegBinary(), [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      ...paths.flatMap((path) => ['-i', path]),
      '-filter_complex', `${normalized}${joins}[${previous}]null[out]`,
      '-map', '[out]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16',
      '-pix_fmt', 'yuv420p', outputPath,
    ], { timeout: 180_000, maxBuffer: 2 * 1024 * 1024 })
    return await readFile(outputPath)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** Stills from a clip at the given fractions of its length, as small JPEGs. */
export async function extractVideoFrames(video: Buffer, fractions: number[]) {
  const directory = await mkdtemp(join(tmpdir(), 'rrit-frames-'))
  try {
    const videoPath = join(directory, 'clip.mp4')
    await writeFile(videoPath, video)
    const { duration } = await probe(videoPath)
    return await Promise.all(fractions.map(async (fraction, index) => {
      const framePath = join(directory, `frame-${index}.jpg`)
      await run(ffmpegBinary(), [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-ss', String(Math.max(0, Math.min(duration - 0.05, duration * fraction))),
        '-i', videoPath, '-frames:v', '1', '-vf', 'scale=768:-2', framePath,
      ], { timeout: 30_000, maxBuffer: 1024 * 1024 })
      return readFile(framePath)
    }))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

// How the music enters and leaves the finished video.
const MUSIC_FADE_IN_SECONDS = 0.5
const MUSIC_FADE_OUT_SECONDS = 1.5

/**
 * The finished video with a music track laid under it: the track is repeated
 * when it is shorter than the video, cut to the video's length, faded in and
 * out and brought to a steady loudness. The picture is copied untouched, and
 * any sound the video already had is replaced.
 */
export async function addMusicToVideo(video: Buffer, music: Buffer) {
  const directory = await mkdtemp(join(tmpdir(), 'rrit-music-'))
  try {
    const videoPath = join(directory, 'video.mp4')
    const musicPath = join(directory, 'music.mp3')
    const outputPath = join(directory, 'scored.mp4')
    await Promise.all([writeFile(videoPath, video), writeFile(musicPath, music)])
    const source = await probe(videoPath)
    const fadeOut = Math.min(MUSIC_FADE_OUT_SECONDS, source.duration / 2)
    await run(ffmpegBinary(), [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', videoPath, '-stream_loop', '-1', '-i', musicPath,
      '-filter_complex',
      `[1:a]atrim=0:${source.duration},asetpts=PTS-STARTPTS,`
        + `afade=t=in:st=0:d=${MUSIC_FADE_IN_SECONDS},afade=t=out:st=${source.duration - fadeOut}:d=${fadeOut},`
        + 'loudnorm=I=-16:TP=-1.5:LRA=11[music]',
      '-map', '0:v', '-map', '[music]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
      '-t', String(source.duration), '-movflags', '+faststart', outputPath,
    ], { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 })
    const scored = await probe(outputPath)
    if (Math.abs(scored.duration - source.duration) > 0.2) throw new Error('Scored video duration is invalid')
    const bytes = await readFile(outputPath)
    if (bytes.length > MAX_FINAL_VIDEO_BYTES) throw new Error('Scored video exceeds delivery size limit')
    return bytes
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** The finished video without its sound; the picture is copied untouched. */
export async function removeMusicFromVideo(video: Buffer) {
  const directory = await mkdtemp(join(tmpdir(), 'rrit-silent-'))
  try {
    const videoPath = join(directory, 'video.mp4')
    const outputPath = join(directory, 'silent.mp4')
    await writeFile(videoPath, video)
    await run(ffmpegBinary(), [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', videoPath, '-map', '0:v', '-c:v', 'copy', '-an', '-movflags', '+faststart', outputPath,
    ], { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 })
    return await readFile(outputPath)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

// How a designed overlay layer arrives: it fades in while rising this far.
const OVERLAY_REVEAL_SECONDS = 0.7
const OVERLAY_RISE_RATIO = 0.016

/**
 * Deterministically compose one provider clip into the delivered MP4: the
 * designed overlay layers are revealed over the motion at their start times.
 */
export async function composeBrandedVideo(input: {
  motion: Buffer
  target: { width: number; height: number }
  // Transparent full-canvas PNGs, each shown from `start` (seconds into the
  // motion) to the end of the motion.
  overlays?: { image: Buffer; start: number }[]
  // A clip made on a wider canvas than the delivery canvas: it is placed whole
  // across the canvas with its top edge at `y` pixels, over a blurred,
  // darkened fill of itself, instead of being cropped to fill.
  placement?: { y: number }
  // A designed full-canvas still shown over the opening of the motion, held
  // for `hold` seconds and then dissolved into the motion over `fade` seconds.
  cover?: { image: Buffer; hold: number; fade: number }
}): Promise<Buffer> {
  const { width, height } = input.target
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0)
    throw new Error('Invalid video composition dimensions')

  const directory = await mkdtemp(join(tmpdir(), 'rrit-video-'))
  try {
    const motionPath = join(directory, 'motion.mp4')
    const outputPath = join(directory, 'final.mp4')
    const overlays = input.overlays || []
    const overlayPaths = overlays.map((_, index) => join(directory, `overlay-${index}.png`))
    const coverPath = join(directory, 'cover.jpg')
    await Promise.all([
      writeFile(motionPath, input.motion),
      ...(input.cover ? [writeFile(coverPath, input.cover.image)] : []),
      ...overlays.map((overlay, index) => writeFile(overlayPaths[index]!, overlay.image)),
    ])
    const source = await probe(motionPath)
    const frame = (label: string) => `fps=30,scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,format=yuv420p,${label}`
    const rise = Math.round(height * OVERLAY_RISE_RATIO)
    const motion = input.placement
      ? `[0:v]fps=30,setpts=PTS-STARTPTS,split[fill][subject];`
        + `[fill]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=${Math.round(width / 40)}:2,eq=brightness=-0.22[blurred];`
        + `[subject]scale=${width}:-2[placed];`
        + `[blurred][placed]overlay=x=0:y='max(0,min(H-h,${Math.round(input.placement.y)}))',setsar=1,format=yuv420p[motion];`
      : `[0:v]${frame('setpts=PTS-STARTPTS')}[motion];`
    // Each layer fades in while sliding up into place, easing out so it lands
    // softly, then stays until the motion ends.
    const layered = overlays.map((overlay, index) => {
      const start = Math.max(0, Math.min(overlay.start, source.duration))
      const end = start + OVERLAY_REVEAL_SECONDS
      return `[${index + 1}:v]format=rgba,fade=in:st=${start}:d=${OVERLAY_REVEAL_SECONDS}:alpha=1[o${index}];`
        + `[${index ? `m${index}` : 'motion'}][o${index}]overlay=x=0:y='if(lt(t,${end}),${rise}*pow(1-max(0,t-${start})/${OVERLAY_REVEAL_SECONDS},3),0)':eval=frame:shortest=1,format=yuv420p[m${index + 1}];`
    }).join('')
    const layeredOut = overlays.length ? `m${overlays.length}` : 'motion'
    const coverInput = overlays.length + 1
    const covered = input.cover
      ? `[${coverInput}:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,format=rgba,`
        + `fade=out:st=${Math.max(0, Math.min(input.cover.hold, source.duration - input.cover.fade))}:d=${input.cover.fade}:alpha=1[cv];`
        + `[${layeredOut}][cv]overlay=x=0:y=0:shortest=1,format=yuv420p[mc];`
      : ''
    const composed = input.cover ? 'mc' : layeredOut
    await run(ffmpegBinary(), [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      '-i', motionPath,
      ...overlayPaths.flatMap((path) => ['-loop', '1', '-framerate', '30', '-t', String(source.duration), '-i', path]),
      ...(input.cover ? ['-loop', '1', '-framerate', '30', '-t', String(source.duration), '-i', coverPath] : []),
      '-filter_complex', `${motion}${layered}${covered}[${composed}]null[out]`,
      '-map', '[out]', '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outputPath,
    ], { timeout: 180_000, maxBuffer: 2 * 1024 * 1024 })
    const final = await probe(outputPath)
    if (final.width !== width || final.height !== height || Math.abs(final.duration - source.duration) > 0.2)
      throw new Error('Composed video dimensions or duration are invalid')
    const bytes = await readFile(outputPath)
    if (bytes.length > MAX_FINAL_VIDEO_BYTES) throw new Error('Composed video exceeds delivery size limit')
    return bytes
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
