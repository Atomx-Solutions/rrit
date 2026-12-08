import type { Asset } from '~~/shared/schemas/workspace'

/** Why a chosen file cannot become a photo asset; the message key to show. */
export class PhotoAssetError extends Error {}

const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_BYTES = 5 * 1024 * 1024
const MIN_SIDE = 100
const MAX_SIDE = 1200

/**
 * A photo the business uploads, scaled down and stored as a JPEG asset whose
 * rights the person has confirmed. Shared by the gallery upload and the first
 * post, so a photo is accepted on the same terms wherever it is added.
 */
export async function photoAssetFromFile(file: File): Promise<Asset> {
  if (!ACCEPTED_TYPES.includes(file.type) || file.size > MAX_BYTES)
    throw new PhotoAssetError('photo.invalidType')
  const bitmap = await createImageBitmap(file)
  if (bitmap.width < MIN_SIDE || bitmap.height < MIN_SIDE) {
    bitmap.close()
    throw new PhotoAssetError('photo.tooSmall')
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return {
    id: crypto.randomUUID(),
    name: file.name,
    url: canvas.toDataURL('image/jpeg', 0.8),
    tags: [],
    rights: true,
    kind: 'photo',
    size: file.size,
  }
}
