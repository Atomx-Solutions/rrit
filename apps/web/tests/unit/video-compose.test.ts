import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { composeBrandedVideo } from '../../server/utils/video-compose'

const run = promisify(execFile)
const target = { width: 360, height: 640 }

async function fixture(seconds = 1) {
  const directory = await mkdtemp(join(tmpdir(), 'rrit-compose-test-'))
  const path = join(directory, 'motion.mp4')
  try {
    await run(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=360x640:r=30:d=${seconds}`,
      '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', path,
    ], { timeout: 30_000 })
    return await readFile(path)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe('composeBrandedVideo', () => {
  it('ends on the motion itself', async () => {
    const motion = await fixture()
    const final = await composeBrandedVideo({ motion, target })
    const directory = await mkdtemp(join(tmpdir(), 'rrit-uncarded-probe-'))
    try {
      const path = join(directory, 'final.mp4')
      const { writeFile } = await import('node:fs/promises')
      await writeFile(path, final)
      const { stdout } = await run(process.env.FFPROBE_PATH || 'ffprobe', [
        '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', path,
      ])
      expect(Number((JSON.parse(stdout) as { format: { duration: string } }).format.duration)).toBeCloseTo(1, 1)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 45_000)
  it('opens on the designed cover and dissolves into the motion', async () => {
    const sharp = (await import('sharp')).default
    const motion = await fixture(2)
    const cover = await sharp({ create: { width: 360, height: 640, channels: 3, background: '#ff0000' } }).jpeg().toBuffer()
    const final = await composeBrandedVideo({ motion, target, cover: { image: cover, hold: 0.5, fade: 0.5 } })
    const directory = await mkdtemp(join(tmpdir(), 'rrit-cover-probe-'))
    try {
      const { writeFile } = await import('node:fs/promises')
      const path = join(directory, 'final.mp4')
      await writeFile(path, final)
      const pixel = async (at: number) => {
        const frame = join(directory, `frame-${at}.png`)
        await run(process.env.FFMPEG_PATH || 'ffmpeg', ['-v', 'error', '-ss', String(at), '-i', path, '-frames:v', '1', '-y', frame])
        const { data } = await sharp(frame).raw().toBuffer({ resolveWithObject: true })
        return { red: data[0]!, blue: data[2]! }
      }
      const opening = await pixel(0.1)
      expect(opening.red).toBeGreaterThan(200)
      expect(opening.blue).toBeLessThan(60)
      const later = await pixel(1.6)
      expect(later.blue).toBeGreaterThan(200)
      expect(later.red).toBeLessThan(60)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 60_000)
  it('rejects a corrupt source video', async () => {
    await expect(composeBrandedVideo({ motion: Buffer.from('bad video'), target })).rejects.toThrow()
  }, 45_000)
})
