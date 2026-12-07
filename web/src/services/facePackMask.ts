import type { HeadwearMaskAnalysis, NormalizedFaceWindow } from '../domain/facePack/types'

export interface AnalyzeMaskOptions {
  /** Pixels with alpha < alphaThreshold are considered transparent (default 16). */
  alphaThreshold?: number
  /** Inward erosion in pixels along the exterior silhouette boundary to prevent rectangular photo bleed (default 2). */
  erodePx?: number
}

function erodeExteriorBoundary(
  exterior: Uint8Array,
  width: number,
  height: number,
  erodePx: number,
  protectBottomOpen = false,
  sideMaxY = height - 1,
): Uint8Array {
  const total = width * height
  let allowed = new Uint8Array(total)
  for (let i = 0; i < total; i++) {
    allowed[i] = exterior[i] ? 0 : 1
  }

  for (let step = 0; step < erodePx; step++) {
    const next = new Uint8Array(allowed)
    for (let y = 0, idx = 0; y < height; y++) {
      for (let x = 0; x < width; x++, idx++) {
        if (!allowed[idx]) continue
        const touchesTopOrSide =
          y === 0 ||
          (y <= sideMaxY && (x === 0 || x === width - 1)) ||
          (!protectBottomOpen && y === height - 1)
        const touchesZeroNeighbor =
          (x > 0 && !allowed[idx - 1]) ||
          (x + 1 < width && !allowed[idx + 1]) ||
          (y > 0 && !allowed[idx - width]) ||
          (y + 1 < height && !allowed[idx + width])
        if (touchesTopOrSide || touchesZeroNeighbor) next[idx] = 0
      }
    }
    allowed = next
  }

  const clipMaskAlpha = new Uint8Array(total)
  for (let i = 0; i < total; i++) {
    clipMaskAlpha[i] = allowed[i] ? 255 : 0
  }
  return clipMaskAlpha
}

/**
 * Flood-fills transparent pixels starting from all 4 borders of an enclosed headwear PNG (`full-hood`)
 * to separate exterior transparent background from the interior headwear silhouette + enclosed face hole.
 * Extracts the LARGEST connected interior transparent component for `holeBounds` so tiny pinholes in
 * stems/ornaments never skew the face window.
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

  let exteriorPixelCount = 0
  for (let i = 0; i < total; i++) {
    if (exterior[i]) exteriorPixelCount++
  }

  // Find the largest connected component among interior transparent pixels (!exterior && alpha < threshold)
  const visitedHole = new Uint8Array(total)
  let bestCount = 0
  let bestMinX = width
  let bestMaxX = -1
  let bestMinY = height
  let bestMaxY = -1
  let bestSumX = 0
  let bestSumY = 0

  for (let i = 0; i < total; i++) {
    if (exterior[i] || visitedHole[i] || rgba[i * 4 + 3]! >= alphaThreshold) continue
    let hHead = 0
    let hTail = 0
    visitedHole[i] = 1
    queue[hTail++] = i
    let cMinX = width
    let cMaxX = -1
    let cMinY = height
    let cMaxY = -1
    let cSumX = 0
    let cSumY = 0

    while (hHead < hTail) {
      const idx = queue[hHead++]!
      const x = idx % width
      const y = (idx - x) / width
      cSumX += x
      cSumY += y
      if (x < cMinX) cMinX = x
      if (x > cMaxX) cMaxX = x
      if (y < cMinY) cMinY = y
      if (y > cMaxY) cMaxY = y

      if (x > 0) {
        const n = idx - 1
        if (!exterior[n] && !visitedHole[n] && rgba[n * 4 + 3]! < alphaThreshold) {
          visitedHole[n] = 1
          queue[hTail++] = n
        }
      }
      if (x + 1 < width) {
        const n = idx + 1
        if (!exterior[n] && !visitedHole[n] && rgba[n * 4 + 3]! < alphaThreshold) {
          visitedHole[n] = 1
          queue[hTail++] = n
        }
      }
      if (y > 0) {
        const n = idx - width
        if (!exterior[n] && !visitedHole[n] && rgba[n * 4 + 3]! < alphaThreshold) {
          visitedHole[n] = 1
          queue[hTail++] = n
        }
      }
      if (y + 1 < height) {
        const n = idx + width
        if (!exterior[n] && !visitedHole[n] && rgba[n * 4 + 3]! < alphaThreshold) {
          visitedHole[n] = 1
          queue[hTail++] = n
        }
      }
    }

    if (hTail > bestCount) {
      bestCount = hTail
      bestMinX = cMinX
      bestMaxX = cMaxX
      bestMinY = cMinY
      bestMaxY = cMaxY
      bestSumX = cSumX
      bestSumY = cSumY
    }
  }

  const clipMaskAlpha = erodeExteriorBoundary(exterior, width, height, erodePx, false)

  let holeBounds: NormalizedFaceWindow | null = null
  if (bestCount >= Math.max(16, total * 0.015) && bestMaxX > bestMinX && bestMaxY > bestMinY) {
    const bw = (bestMaxX - bestMinX + 1) / width
    const bh = (bestMaxY - bestMinY + 1) / height
    const cx = bestSumX / bestCount / width
    const cy = bestSumY / bestCount / height
    holeBounds = { cx, cy, w: bw, h: bh }
  }

  return {
    width,
    height,
    clipMaskAlpha,
    holeBounds,
    exteriorPixelCount,
    holePixelCount: bestCount,
  }
}

/**
 * Flood-fills exterior transparency for open-bottom horseshoe/arch headwear (`open-hood`, such as
 * `r1c3-afro-wreath`): floods from top, left, and right borders down to `archBottomRatio` without
 * flooding upward through the open chin gap at the bottom.
 */
export function analyzeOpenHoodMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: AnalyzeMaskOptions & { archBottomRatio?: number } = {},
): HeadwearMaskAnalysis {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('头套蒙版尺寸无效。')
  }
  if (rgba.length !== width * height * 4) {
    throw new Error('头套蒙版像素缓冲区长度不匹配。')
  }

  const alphaThreshold = Math.max(1, Math.min(254, options.alphaThreshold ?? 16))
  const erodePx = Math.max(0, Math.min(12, Math.floor(options.erodePx ?? 2)))
  const sideMaxY = Math.max(1, Math.min(height - 1, Math.floor(height * (options.archBottomRatio ?? 0.8))))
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

  for (let x = 0; x < width; x++) trySeed(x)
  for (let y = 1; y <= sideMaxY; y++) {
    trySeed(y * width)
    trySeed(y * width + (width - 1))
  }

  while (head < tail) {
    const idx = queue[head++]!
    const x = idx % width
    const y = (idx - x) / width
    if (y >= sideMaxY) continue
    if (x > 0) trySeed(idx - 1)
    if (x + 1 < width) trySeed(idx + 1)
    if (y > 0) trySeed(idx - width)
    if (y + 1 <= sideMaxY) trySeed(idx + width)
  }

  let exteriorPixelCount = 0
  for (let i = 0; i < total; i++) {
    if (exterior[i]) exteriorPixelCount++
  }

  const clipMaskAlpha = erodeExteriorBoundary(exterior, width, height, erodePx, true, sideMaxY)
  return {
    width,
    height,
    clipMaskAlpha,
    holeBounds: null,
    exteriorPixelCount,
    holePixelCount: 0,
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
 * Draws a soft-feathered oval clip mask (used for non-cutout photos)
 * onto an existing CanvasRenderingContext2D with `destination-in`.
 */
export function applySoftOvalMask(
  context: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  featherRatio = 0.12,
): void {
  if (rx <= 0 || ry <= 0) return
  context.save()
  context.globalCompositeOperation = 'destination-in'
  context.translate(cx, cy)
  context.scale(rx, ry)
  const inner = Math.max(0.55, Math.min(0.96, 1 - featherRatio))
  const gradient = context.createRadialGradient(0, 0, inner, 0, 0, 1)
  gradient.addColorStop(0, 'rgba(255,255,255,1)')
  gradient.addColorStop(0.75, 'rgba(255,255,255,0.94)')
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  context.fillStyle = gradient
  context.beginPath()
  context.arc(0, 0, 1.02, 0, Math.PI * 2)
  context.fill()
  context.restore()
}

function applyCompositeMaskBuffer(
  targetCtx: CanvasRenderingContext2D,
  width: number,
  height: number,
  drawMaskShapes: (maskCtx: CanvasRenderingContext2D) => void,
): void {
  const maskCanvas = document.createElement('canvas')
  maskCanvas.width = Math.max(1, Math.round(width))
  maskCanvas.height = Math.max(1, Math.round(height))
  const maskCtx = maskCanvas.getContext('2d')
  if (!maskCtx) return
  try {
    drawMaskShapes(maskCtx)
    targetCtx.save()
    targetCtx.globalCompositeOperation = 'destination-in'
    targetCtx.drawImage(maskCanvas, 0, 0, width, height)
    targetCtx.restore()
  } finally {
    maskCanvas.width = 0
    maskCanvas.height = 0
  }
}

/**
 * Clips ONLY the lower portion (`y >= splitY`) of an `open-hood` slot with a soft chin oval
 * when the source photo is an un-cutout rectangle.
 */
export function applyLowerChinOvalMask(
  context: CanvasRenderingContext2D,
  slotWidth: number,
  slotHeight: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  splitYRatio = 0.76,
  featherRatio = 0.12,
): void {
  if (rx <= 0 || ry <= 0 || slotWidth <= 0 || slotHeight <= 0) return
  const splitY = slotHeight * splitYRatio
  const inner = Math.max(0.55, Math.min(0.96, 1 - featherRatio))

  applyCompositeMaskBuffer(context, slotWidth, slotHeight, (mctx) => {
    mctx.fillStyle = '#ffffff'
    mctx.fillRect(0, 0, slotWidth, splitY + 1)

    mctx.save()
    mctx.beginPath()
    mctx.rect(0, splitY, slotWidth, slotHeight - splitY)
    mctx.clip()
    mctx.translate(cx, cy)
    mctx.scale(rx, ry)
    const gradient = mctx.createRadialGradient(0, 0, inner, 0, 0, 1)
    gradient.addColorStop(0, 'rgba(255,255,255,1)')
    gradient.addColorStop(0.75, 'rgba(255,255,255,0.94)')
    gradient.addColorStop(1, 'rgba(255,255,255,0)')
    mctx.fillStyle = gradient
    mctx.beginPath()
    mctx.arc(0, 0, 1.02, 0, Math.PI * 2)
    mctx.fill()
    mctx.restore()
  })
}

/**
 * Ear-preserving mask for `top-hat` (`r1c1-santa-hat`) with pre-cutout transparent head photos:
 * - Above `brimSplitY` (inside the Santa hat crown): clips to a dome oval tucked behind the red hat
 *   so tall dark hair domes NEVER poke out above the hat or left into the tail.
 * - Below `brimSplitY` (under the white fur brim): leaves 100% of the width & height UNCLIPPED so
 *   BOTH real baby ears and the real baby chin show naturally just like studio portraits!
 */
export function applyTopHatEarPreservingMask(
  context: CanvasRenderingContext2D,
  slotWidth: number,
  slotHeight: number,
  cx: number,
  cy: number,
  domeRx: number,
  domeRy: number,
  brimSplitY?: number,
): void {
  if (slotWidth <= 0 || slotHeight <= 0 || domeRx <= 0 || domeRy <= 0) return
  const splitY = brimSplitY ?? cy - domeRy * 0.42

  applyCompositeMaskBuffer(context, slotWidth, slotHeight, (mctx) => {
    // Keep everything below the hat brim 100% intact (both real ears + real chin!)
    mctx.fillStyle = '#ffffff'
    mctx.fillRect(0, splitY, slotWidth, slotHeight - splitY)

    // Above the hat brim, tuck hair dome inside the red hat silhouette
    mctx.save()
    mctx.beginPath()
    mctx.rect(0, 0, slotWidth, splitY + 2)
    mctx.clip()
    mctx.translate(cx, splitY)
    mctx.scale(domeRx, Math.max(8, domeRy * 0.72))
    const grad = mctx.createRadialGradient(0, 0, 0.8, 0, 0, 1)
    grad.addColorStop(0, 'rgba(255,255,255,1)')
    grad.addColorStop(1, 'rgba(255,255,255,0)')
    mctx.fillStyle = grad
    mctx.beginPath()
    mctx.arc(0, 0, 1.02, 0, Math.PI * 2)
    mctx.fill()
    mctx.restore()
  })
}

/**
 * Ear-tip-preserving mask for `hat-beard` (`r3c2`, `r4c3`) with pre-cutout transparent head photos:
 * - Clips ONLY the upper hair dome above the Santa hat crown (`y < topDomeY`) and the lower chin
 *   below the white beard (`y > botBeardY`), while keeping the middle cheek band wide open so
 *   both real ear tips show naturally between the hat brim and beard!
 */
export function applyHatBeardEarPreservingMask(
  context: CanvasRenderingContext2D,
  slotWidth: number,
  slotHeight: number,
  cx: number,
  cy: number,
  domeRx: number,
  domeRy: number,
): void {
  if (slotWidth <= 0 || slotHeight <= 0 || domeRx <= 0 || domeRy <= 0) return
  const topSplitY = cy - domeRy * 0.44
  const botSplitY = cy + domeRy * 0.86

  applyCompositeMaskBuffer(context, slotWidth, slotHeight, (mctx) => {
    // Middle band (between hat brim and beard): wide open so both ear tips stay intact!
    mctx.fillStyle = '#ffffff'
    mctx.fillRect(0, topSplitY, slotWidth, Math.max(2, botSplitY - topSplitY))

    // Top dome (tucked under Santa hat)
    mctx.save()
    mctx.beginPath()
    mctx.rect(0, 0, slotWidth, topSplitY + 2)
    mctx.clip()
    mctx.translate(cx, topSplitY)
    mctx.scale(domeRx, Math.max(8, domeRy * 0.7))
    const topGrad = mctx.createRadialGradient(0, 0, 0.8, 0, 0, 1)
    topGrad.addColorStop(0, 'rgba(255,255,255,1)')
    topGrad.addColorStop(1, 'rgba(255,255,255,0)')
    mctx.fillStyle = topGrad
    mctx.beginPath()
    mctx.arc(0, 0, 1.02, 0, Math.PI * 2)
    mctx.fill()
    mctx.restore()

    // Bottom chin dome (tucked behind white beard)
    mctx.save()
    mctx.beginPath()
    mctx.rect(0, botSplitY - 2, slotWidth, slotHeight - botSplitY + 2)
    mctx.clip()
    mctx.translate(cx, botSplitY)
    mctx.scale(domeRx * 0.9, Math.max(8, domeRy * 0.62))
    const botGrad = mctx.createRadialGradient(0, 0, 0.75, 0, 0, 1)
    botGrad.addColorStop(0, 'rgba(255,255,255,1)')
    botGrad.addColorStop(1, 'rgba(255,255,255,0)')
    mctx.fillStyle = botGrad
    mctx.beginPath()
    mctx.arc(0, 0, 1.02, 0, Math.PI * 2)
    mctx.fill()
    mctx.restore()
  })
}
