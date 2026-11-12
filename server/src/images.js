// Pictures the learner sends with a message (screenshots of textbook pages, a photo of handwriting…). Each is kept in data/images,
// named by a hash of its bytes, and listed with its message, so the chat can show it again later.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './db.js'

export const imagesDir = join(dataDir, 'images')
mkdirSync(imagesDir, { recursive: true })

const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }
export const MAX_IMAGES = 10
const MAX_BYTES = 8 * 1024 * 1024

export class ImageError extends Error {}

/** Checks and stores pictures sent as { type, data (base64) }. Returns [{ file, mediaType, data }] (data kept for sending to Claude). */
export function saveImages(list) {
  if (!Array.isArray(list) || !list.length) return []
  if (list.length > MAX_IMAGES) throw new ImageError(`At most ${MAX_IMAGES} pictures per message.`)
  return list.map((img) => {
    const ext = TYPES[img?.type]
    if (!ext) throw new ImageError('Pictures must be PNG, JPEG, WebP or GIF.')
    const bytes = Buffer.from(String(img.data ?? ''), 'base64')
    if (!bytes.length) throw new ImageError('A picture was empty.')
    if (bytes.length > MAX_BYTES) throw new ImageError('A picture is too large (8 MB at most).')
    const file = `${createHash('sha1').update(bytes).digest('hex')}.${ext}`
    const path = join(imagesDir, file)
    if (!existsSync(path)) writeFileSync(path, bytes)
    return { file, mediaType: img.type, data: bytes.toString('base64') }
  })
}

export const isImageFile = (name) => /^[0-9a-f]{40}\.(png|jpg|webp|gif)$/.test(name)
export const mimeOf = (name) => Object.entries(TYPES).find(([, ext]) => name.endsWith(`.${ext}`))?.[0] ?? 'application/octet-stream'
