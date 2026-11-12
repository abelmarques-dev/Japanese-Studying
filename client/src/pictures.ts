import type { Picture } from './api'

// Big screenshots are scaled down to this many pixels on their long side: still sharp enough to read small print and furigana, and
// well within what Claude takes per picture.
const MAX_SIDE = 2400
const MAX_BYTES = 6 * 1024 * 1024

const readAsDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('The picture could not be read.'))
    r.readAsDataURL(blob)
  })

const loadImage = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('That file is not a picture the app can read.'))
    img.src = url
  })

/** A pasted, dropped or picked picture, ready to send (scaled down when it's very large). */
export async function toPicture(file: File | Blob, name = 'picture'): Promise<Picture> {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('Only PNG, JPEG, WebP or GIF pictures.')
  let url = await readAsDataUrl(file)
  let type = file.type
  const img = await loadImage(url)
  const side = Math.max(img.naturalWidth, img.naturalHeight)
  if (side > MAX_SIDE || file.size > MAX_BYTES) {
    const scale = Math.min(1, MAX_SIDE / side)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(img.naturalWidth * scale)
    canvas.height = Math.round(img.naturalHeight * scale)
    const g = canvas.getContext('2d')!
    g.imageSmoothingQuality = 'high'
    g.drawImage(img, 0, 0, canvas.width, canvas.height)
    // PNG keeps text crisp; if that is still too big, a high-quality JPEG.
    url = canvas.toDataURL('image/png')
    type = 'image/png'
    if (url.length * 0.75 > MAX_BYTES) {
      url = canvas.toDataURL('image/jpeg', 0.9)
      type = 'image/jpeg'
    }
  }
  return { type, data: url.slice(url.indexOf(',') + 1), name, preview: url }
}

/** The pictures among pasted or dropped items. */
export function picturesIn(items: DataTransferItemList | null | undefined): File[] {
  return [...(items ?? [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()!).filter(Boolean)
}
