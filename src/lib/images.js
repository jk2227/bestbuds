const FULL = { side: 1600, quality: 0.85 }
const SMALL = { side: 800, quality: 0.8 } // what the feed shows

// Turns a photo into two JPEGs, { full, small }. Redrawing it also drops the
// metadata phones embed, including where the photo was taken.
export async function preparePhoto(file) {
  const bitmap = await open(file)
  const full = await toJpeg(bitmap, FULL)
  const small = await toJpeg(bitmap, SMALL)
  bitmap.close()
  if (!full || !small) throw new Error(`"${file.name}" couldn't be processed.`)
  return { full, small }
}

// Turns a photo into a small square JPEG, cropped to its middle.
export async function prepareAvatar(file) {
  const bitmap = await open(file)
  const side = Math.min(bitmap.width, bitmap.height)
  const square = await createImageBitmap(
    bitmap,
    Math.floor((bitmap.width - side) / 2),
    Math.floor((bitmap.height - side) / 2),
    side,
    side,
  )
  bitmap.close()
  const blob = await toJpeg(square, { side: 256, quality: 0.85 })
  square.close()
  if (!blob) throw new Error(`"${file.name}" couldn't be processed.`)
  return blob
}

async function open(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error(`"${file.name}" can't be opened as a photo. Try a JPEG or PNG.`)
  }
}

function toJpeg(bitmap, { side, quality }) {
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff' // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}
