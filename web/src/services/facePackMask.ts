import type { HeadwearMaskAnalysis, NormalizedFaceWindow } from '../domain/facePack/types'

export interface AnalyzeMaskOptions {
  /** Pixels with alpha < alphaThreshold are considered transparent (default 16). */
  alphaThreshold?: number
  /** Inward erosion in pixels along the exterior silhouette boundary to prevent rectangular photo bleed (default 2). */
  erodePx?: number
}

/**
 * Flood-fills transparent pixels starting from all 4 borders of a headwear PNG to separate
 * exterior transparent background from the interior headwear silhouette + enclosed face hole.
 *
 * Result:
 * - `clipMaskAlpha`: 255 inside headwear silhouette (opaque rim + enclosed face hole), 0 outside.
 *   Eroded inward by `erodePx` along the exterior edge so the underlying face photo never peeks out.
 * - `holeBounds`: automatically measured bounding box & centroid of the enclosed face hole, if present.
 */
export function analyzeHeadwearMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: AnalyzeMaskOptions = {},
): HeadwearMaskAnalysis {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('头套蒙版尺寸无效。')
  }
  if (rgba.length !== width * height * 4) {
    throw new Error('头套蒙版像素缓冲区长度不匹配。')
  }

  const alphaThreshold = Math.max(1, Math.min(254, options.alphaThreshold ?? 16))
  const erodePx = Math.max(0, Math.min(12, Math.floor(options.erodePx ?? 2)))
  const total = width * height
  const exterior = new Uint8Array(total)
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0

  const trySeed = (idx: number): void => {
    if (exterior[idx]) return
    if (rgba[idx * 4 + 3]! < alphaThreshold) {
      exterior[idx] = 1
      queue[tail++] = idx
    }
  }

  for (let x = 0; x < width; x++) {
    trySeed(x)
    trySeed((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    trySeed(y * width)
    trySeed(y * width + (width - 1))
  }

  while (head < tail) {
    const idx = queue[head++]!
    const x = idx % width
    const y = (idx - x) / width

    if (x > 0) trySeed(idx - 1)
    if (x + 1 < width) trySeed(idx + 1)
    if (y > 0) trySeed(idx - width)
    if (y + 1 < height) trySeed(idx + width)
  }

  // Measure interior transparent pixels (not reachable from outside => enclosed face hole).
  let holeMinX = width
  let holeMinY = height
  let holeMaxX = -1
  let holeMaxY = -1
  let holePixelCount = 0
  let holeSumX = 0
  let holeSumY = 0
  let exteriorPixelCount = 0

  for (let y = 0, idx = 0; y < height; y++) {
    for (let x = 0; x < width; x++, idx++) {
      if (exterior[idx]) {
        exteriorPixelCount++
      } else if (rgba[idx * 4 + 3]! < alphaThreshold) {
        holePixelCount++
        holeSumX += x
        holeSumY += y
        if (x < holeMinX) holeMinX = x
        if (x > holeMaxX) holeMaxX = x
        if (y < holeMinY) holeMinY = y
        if (y > holeMaxY) holeMaxY = y
      }
    }
  }

  // Build allowed clip mask: everything NOT exterior, then erode inward along the exterior boundary.
  let allowed = new Uint8Array(total)
  for (let i = 0; i < total; i++) {
    allowed[i] = exterior[i] ? 0 : 1
  }

  for (let step = 0; step < erodePx; step++) {
    const next = new Uint8Array(allowed)
    for (let y = 0, idx = 0; y < height; y++) {
      for (let x = 0; x < width; x++, idx++) {
        if (!allowed[idx]) continue
        const touchesOutside =
          x === 0 ||
          x === width - 1 ||
          y === 0 ||
          y === height - 1 ||
          !allowed[idx - 1] ||
          !allowed[idx + 1] ||
          !allowed[idx - width] ||
          !allowed[idx + width]
        if (touchesOutside) next[idx] = 0
      }
    }
    allowed = next
  }

  const clipMaskAlpha = new Uint8Array(total)
  for (let i = 0; i < total; i++) {
    clipMaskAlpha[i] = allowed[i] ? 255 : 0
  }

  let holeBounds: NormalizedFaceWindow | null = null
  // Require at least 1.5% of image area so tiny pinholes in ornaments aren't mistaken for face windows.
  if (holePixelCount >= Math.max(16, total * 0.015) && holeMaxX > holeMinX && holeMaxY > holeMinY) {
    const bw = (holeMaxX - holeMinX + 1) / width
    const bh = (holeMaxY - holeMinY + 1) / height
    const cx = holeSumX / holePixelCount / width
    const cy = holeSumY / holePixelCount / height
    holeBounds = { cx, cy, w: bw, h: bh }
  }

  return {
    width,
    height,
    clipMaskAlpha,
    holeBounds,
    exteriorPixelCount,
    holePixelCount,
  }
}

/**
 * Converts a HeadwearMaskAnalysis into an alpha-channel Canvas usable with `destination-in`.
 */
export function buildClipMaskCanvas(analysis: HeadwearMaskAnalysis): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = analysis.width
  canvas.height = analysis.height
  const context = canvas.getContext('2d')
  if (!context) return canvas
  const imageData = context.createImageData(analysis.width, analysis.height)
  const data = imageData.data
  const alpha = analysis.clipMaskAlpha
  for (let i = 0, p = 0; i < alpha.length; i++, p += 4) {
    data[p] = 255
    data[p + 1] = 255
    data[p + 2] = 255
    data[p + 3] = alpha[i]!
  }
  context.putImageData(imageData, 0, 0)
  return canvas
}

/**
 * Draws a soft-feathered oval clip mask (used for `hat-beard` and non-cutout `top-hat` slots)
 * onto an existing CanvasRenderingContext2D with `destination-in`.
 */
export function applySoftOvalMask(
  context: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  featherRatio = 0.14,
): void {
  if (rx <= 0 || ry <= 0) return
  context.save()
  context.globalCompositeOperation = 'destination-in'
  context.translate(cx, cy)
  context.scale(rx, ry)
  const inner = Math.max(0.55, Math.min(0.96, 1 - featherRatio))
  const gradient = context.createRadialGradient(0, 0, inner, 0, 0, 1)
  gradient.addColorStop(0, 'rgba(255,255,255,1)')
  gradient.addColorStop(0.7, 'rgba(255,255,255,0.92)')
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  context.fillStyle = gradient
  context.beginPath()
  context.arc(0, 0, 1.02, 0, Math.PI * 2)
  context.fill()
  context.restore()
}
