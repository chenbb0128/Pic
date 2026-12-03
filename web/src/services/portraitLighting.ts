/**
 * Portrait lighting enhancer ported cleanly from `public/embedded/heart-star/photo-lighting.js`.
 * Preserves black points (hair/pupils), gently lifts underexposed baby skin midtones without
 * channel clipping, and applies subtle luminance detail sharpening.
 */

const MAX_PIXELS = 40_000_000

export const DEFAULT_PORTRAIT_LIGHTING = 15

function validateSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > MAX_PIXELS) {
    throw new Error('照片尺寸无效或超过 4000 万像素，请缩小照片后再补光。')
  }
}

function validateStrength(strength: number): void {
  if (!Number.isFinite(strength) || strength < 0 || strength > 200) {
    throw new Error('补光强度须在 0% 到 200% 之间。')
  }
}

function computeGainCurve(pixels: Uint8ClampedArray, strength: number): Float64Array {
  const histogram = new Float64Array(256)
  const step = Math.max(1, Math.floor(pixels.length / 4 / 65536))
  let total = 0

  for (let i = 0; i < pixels.length; i += step * 4) {
    const alpha = pixels[i + 3]! / 255
    if (alpha < 0.1) continue
    const light = Math.round(0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!)
    // Exclude near-black and near-white studio backdrops from skewing skin tone estimation.
    if (light < 5 || light >= 245) continue
    histogram[light] = histogram[light]! + alpha
    total += alpha
  }

  let middle = 0
  let count = 0
  while (middle < 255 && count + histogram[middle]! < total * 0.6) {
    count += histogram[middle]!
    middle++
  }

  const gamma = total
    ? Math.max(0.45, Math.min(0.95, Math.log(0.6) / Math.log(Math.min(0.99, Math.max(0.02, middle / 255)))))
    : 1

  const gains = new Float64Array(256)
  gains[0] = 1
  for (let i = 1; i < 256; i++) {
    const y = i / 255
    const blackProtection = (y * y) / (y * y + 0.0256)
    const shadowBoost = 1 + 0.5 * (1 - y)
    const toneLift = (Math.pow(y, gamma) - y) * blackProtection * (1 - y) * shadowBoost
    const midtoneGate = Math.max(0, Math.min(1, (y - 0.08) / 0.12))
    const exposureLift = Math.pow(1 - y, 1.4) * 0.2 * blackProtection * shadowBoost * midtoneGate
    const lifted = y + ((toneLift + exposureLift) * strength) / 100
    gains[i] = Math.max(1, lifted / y)
  }
  return gains
}

function shadePixels(pixels: Uint8ClampedArray, gains: Float64Array): void {
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue
    const r = pixels[i]!
    const g = pixels[i + 1]!
    const b = pixels[i + 2]!
    const max = Math.max(r, g, b)
    if (!max) continue
    const light = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)
    const gain = Math.min(gains[light]!, 255 / max)
    pixels[i] = Math.round(r * gain)
    pixels[i + 1] = Math.round(g * gain)
    pixels[i + 2] = Math.round(b * gain)
  }
}

function sharpenPixels(pixels: Uint8ClampedArray, width: number, height: number, strength: number): void {
  if (strength <= 0 || width * height < 2) return
  const luma = new Uint8Array(width * height)
  for (let index = 0, pixel = 0; index < luma.length; index++, pixel += 4) {
    if (pixels[pixel + 3]! >= 26) {
      luma[index] = Math.round(0.2126 * pixels[pixel]! + 0.7152 * pixels[pixel + 1]! + 0.0722 * pixels[pixel + 2]!)
    }
  }
  const amount = (0.12 * strength) / 100
  for (let y = 0, index = 0; y < height; y++) {
    for (let x = 0; x < width; x++, index++) {
      const pixel = index * 4
      if (pixels[pixel + 3]! < 26) continue
      if (luma[index]! >= 225) continue
      let total = 0
      let count = 0
      if (x > 0 && pixels[pixel - 4 + 3]! >= 26) {
        total += luma[index - 1]!
        count++
      }
      if (x + 1 < width && pixels[pixel + 4 + 3]! >= 26) {
        total += luma[index + 1]!
        count++
      }
      if (y > 0 && pixels[pixel - width * 4 + 3]! >= 26) {
        total += luma[index - width]!
        count++
      }
      if (y + 1 < height && pixels[pixel + width * 4 + 3]! >= 26) {
        total += luma[index + width]!
        count++
      }
      if (!count || !luma[index]) continue
      const detail = (luma[index]! - total / count) * amount
      if (!detail) continue
      const max = Math.max(pixels[pixel]!, pixels[pixel + 1]!, pixels[pixel + 2]!)
      if (!max) continue
      const gain = Math.min((luma[index]! + detail) / luma[index]!, 255 / max)
      pixels[pixel] = Math.max(0, Math.min(255, Math.round(pixels[pixel]! * gain)))
      pixels[pixel + 1] = Math.max(0, Math.min(255, Math.round(pixels[pixel + 1]! * gain)))
      pixels[pixel + 2] = Math.max(0, Math.min(255, Math.round(pixels[pixel + 2]! * gain)))
    }
  }
}

export function adjustPortraitLightingPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  strength: number,
): Uint8ClampedArray {
  validateSize(width, height)
  validateStrength(strength)
  if (rgba.length !== width * height * 4) {
    throw new Error('无法读取照片像素，原图已保留。')
  }
  const output = new Uint8ClampedArray(rgba)
  if (strength > 0) {
    shadePixels(output, computeGainCurve(output, strength))
    sharpenPixels(output, width, height, strength)
  }
  return output
}

const litCanvasCache = new WeakMap<HTMLImageElement | HTMLCanvasElement, Map<number, HTMLCanvasElement>>()

/**
 * Returns a cached portrait-lit canvas for the given image and lighting strength (0..200).
 * Returns the original image directly when strength is 0.
 */
export function getLitPortraitSource(
  image: HTMLImageElement | HTMLCanvasElement,
  strength: number,
): HTMLImageElement | HTMLCanvasElement {
  const clamped = Math.round(Math.max(0, Math.min(200, Number(strength) || 0)))
  if (clamped === 0) return image

  let perImage = litCanvasCache.get(image)
  const existing = perImage?.get(clamped)
  if (existing) return existing

  const width = image instanceof HTMLImageElement ? image.naturalWidth : image.width
  const height = image instanceof HTMLImageElement ? image.naturalHeight : image.height
  validateSize(width, height)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return image

  context.drawImage(image, 0, 0, width, height)
  const imageData = context.getImageData(0, 0, width, height)
  const adjusted = adjustPortraitLightingPixels(imageData.data, width, height, clamped)
  imageData.data.set(adjusted)
  context.putImageData(imageData, 0, 0)

  if (!perImage) {
    perImage = new Map()
    litCanvasCache.set(image, perImage)
  }
  // Keep at most 4 cached strength levels per photo to avoid unbounded memory growth.
  if (perImage.size >= 4) {
    const oldestKey = perImage.keys().next().value
    if (oldestKey !== undefined) {
      const old = perImage.get(oldestKey)
      if (old) {
        old.width = 0
        old.height = 0
      }
      perImage.delete(oldestKey)
    }
  }
  perImage.set(clamped, canvas)
  return canvas
}
