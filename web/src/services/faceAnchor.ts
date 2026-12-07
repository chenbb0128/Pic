import {
  defaultFaceAnchor,
  type FaceAnchor,
  type FacePackSlot,
  type GlobalFaceAdjust,
  type NormalizedFaceWindow,
  type SlotTransformOverride,
} from '../domain/facePack/types'

interface NativeFaceDetectorResult {
  boundingBox: { x: number; y: number; width: number; height: number }
  landmarks?: Array<{ type?: string; locations?: Array<{ x: number; y: number }> }>
}

interface NativeFaceDetectorCtor {
  new (options?: { fastMode?: boolean; maxDetectedFaces?: number }): {
    detect(image: HTMLImageElement | HTMLCanvasElement): Promise<NativeFaceDetectorResult[]>
  }
}

export interface SlotFacePlacement {
  /** Target center X in slot local pixels. */
  targetX: number
  /** Target center Y in slot local pixels. */
  targetY: number
  /** Source anchor center X in source image pixels. */
  anchorSrcX: number
  /** Source anchor center Y in source image pixels. */
  anchorSrcY: number
  /** Uniform scale applied to source image pixels. */
  scale: number
  /** Total rotation in radians. */
  rotationRad: number
  /** Effective face window used for placement (normalized to slot). */
  window: NormalizedFaceWindow
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function isBrightSkinPixel(r: number, g: number, b: number, minLuma = 108): boolean {
  if (!(r > g && g > b * 0.84 && r - b > 16)) return false
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
  const luma = 0.299 * r + 0.587 * g + 0.114 * b
  return cb >= 76 && cb <= 128 && cr >= 132 && cr <= 174 && luma >= minLuma && luma <= 246
}

function detectBorderWhiteBackground(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array | null {
  let borderTotal = 0
  let borderWhite = 0
  const isNearWhite = (idx: number): boolean => {
    const p = idx * 4
    return rgba[p + 3]! >= 220 && rgba[p]! >= 245 && rgba[p + 1]! >= 245 && rgba[p + 2]! >= 245
  }

  for (let x = 0; x < width; x++) {
    borderTotal += 2
    if (isNearWhite(x)) borderWhite++
    if (isNearWhite((height - 1) * width + x)) borderWhite++
  }
  for (let y = 1; y < height - 1; y++) {
    borderTotal += 2
    if (isNearWhite(y * width)) borderWhite++
    if (isNearWhite(y * width + (width - 1))) borderWhite++
  }

  if (borderTotal === 0 || borderWhite / borderTotal < 0.72) return null

  const total = width * height
  const bg = new Uint8Array(total)
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0
  const seed = (idx: number): void => {
    if (!bg[idx] && isNearWhite(idx)) {
      bg[idx] = 1
      queue[tail++] = idx
    }
  }
  for (let x = 0; x < width; x++) {
    seed(x)
    seed((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    seed(y * width)
    seed(y * width + (width - 1))
  }
  while (head < tail) {
    const idx = queue[head++]!
    const x = idx % width
    const y = (idx - x) / width
    if (x > 0) seed(idx - 1)
    if (x + 1 < width) seed(idx + 1)
    if (y > 0) seed(idx - width)
    if (y + 1 < height) seed(idx + width)
  }
  return bg
}

/**
 * Pure pixel-based face anchor estimator usable both in browser and unit tests.
 *
 * Key accuracy design for real baby head cutouts (with thick bangs & protruding ears):
 * 1. Detects isolated cutout silhouettes (alpha transparency OR flood-filled pure-white studio backdrop).
 * 2. Scans row-by-row bright facial skin density inside the head silhouette so thick dark bangs/hair
 *    domes do not pull `cy` upward onto the forehead, and protruding ears at eye level do not
 *    over-inflate `radiusX`.
 * 3. Falls back to center-weighted YCbCr skin-tone estimation for full-frame opaque photos.
 */
export function estimateFaceAnchorFromPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): FaceAnchor {
  if (width < 2 || height < 2 || rgba.length !== width * height * 4) {
    return defaultFaceAnchor()
  }

  const total = width * height
  let transparentCount = 0
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i]! < 32) transparentCount++
  }

  const whiteBg = transparentCount / total < 0.12 ? detectBorderWhiteBackground(rgba, width, height) : null
  let backgroundCount = transparentCount
  if (whiteBg) {
    backgroundCount = 0
    for (let i = 0; i < total; i++) {
      if (whiteBg[i] || rgba[i * 4 + 3]! < 32) backgroundCount++
    }
  }

  // Case 1: Isolated head / bust cutout (transparent PNG or white-backdrop cutout)
  if (backgroundCount / total >= 0.12) {
    let fgMinX = width
    let fgMaxX = -1
    let fgMinY = height
    let fgMaxY = -1
    const isSkinPx = new Uint8Array(total)
    const rowSkin = new Int32Array(height)

    for (let y = 0, idx = 0; y < height; y++) {
      for (let x = 0; x < width; x++, idx++) {
        const p = idx * 4
        if (rgba[p + 3]! < 32 || (whiteBg && whiteBg[idx])) continue
        if (x < fgMinX) fgMinX = x
        if (x > fgMaxX) fgMaxX = x
        if (y < fgMinY) fgMinY = y
        if (y > fgMaxY) fgMaxY = y
        if (isBrightSkinPixel(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!, 108)) {
          isSkinPx[idx] = 1
          rowSkin[y]!++
        }
      }
    }

    if (fgMaxX > fgMinX && fgMaxY > fgMinY) {
      const fgW = fgMaxX - fgMinX + 1
      const fgH = fgMaxY - fgMinY + 1
      // Cap vertical scan to upper head region in case of full-body portrait cutout
      const scanMaxY = Math.min(fgMaxY, fgMinY + Math.round(fgW * 1.45))
      let maxRowSkin = 0
      for (let y = fgMinY; y <= scanMaxY; y++) {
        if (rowSkin[y]! > maxRowSkin) maxRowSkin = rowSkin[y]!
      }

      if (maxRowSkin >= Math.max(3, width * 0.08)) {
        // Locate exact eyebrow / bangs-fringe transition where skin width jumps sharply
        let skinTopY = fgMinY
        for (let y = fgMinY; y <= scanMaxY; y++) {
          if (rowSkin[y]! >= maxRowSkin * 0.5) {
            skinTopY = y
            break
          }
        }
        let skinBotY = scanMaxY
        for (let y = scanMaxY; y >= skinTopY; y--) {
          if (rowSkin[y]! >= maxRowSkin * 0.12) {
            skinBotY = y
            break
          }
        }

        const skinH = Math.max(4, skinBotY - skinTopY + 1)
        const hairAbove = Math.max(0, skinTopY - fgMinY)
        // Include a full natural curtain of bangs/forehead (~42–46% of skinH) so bangs show
        // naturally under hood rims just like studio reference sheets, without letting giant hair domes dominate.
        const topInclude = Math.min(hairAbove * 0.52, skinH * 0.45)
        const faceTopY = skinTopY - topInclude
        const faceBotY = skinBotY

        const measureSpan = (y0: number, y1: number): { span: number; center: number } | null => {
          let sumSpan = 0
          let sumCenter = 0
          let cnt = 0
          const startY = Math.max(0, Math.round(y0))
          const endY = Math.min(height - 1, Math.round(y1))
          for (let y = startY; y <= endY; y++) {
            let lx = width
            let rx = -1
            for (let x = fgMinX; x <= fgMaxX; x++) {
              if (isSkinPx[y * width + x]) {
                if (x < lx) lx = x
                if (x > rx) rx = x
              }
            }
            if (rx > lx) {
              sumSpan += rx - lx + 1
              sumCenter += (lx + rx) / 2
              cnt++
            }
          }
          return cnt > 0 ? { span: sumSpan / cnt, center: sumCenter / cnt } : null
        }

        const upperEarBand = measureSpan(skinTopY + skinH * 0.1, skinTopY + skinH * 0.42)
        const lowerCheekBand = measureSpan(skinTopY + skinH * 0.5, skinTopY + skinH * 0.72)

        const cxPx = lowerCheekBand
          ? lowerCheekBand.center
          : upperEarBand
            ? upperEarBand.center
            : (fgMinX + fgMaxX + 1) / 2
        // Compare ear-level width against lower-cheek width so protruding ears stay tucked inside hoods
        const rawSpan =
          lowerCheekBand && upperEarBand
            ? Math.min(upperEarBand.span * 0.84, lowerCheekBand.span * 1.06)
            : (lowerCheekBand?.span ?? upperEarBand?.span ?? fgW * 0.76)

        return {
          cx: clamp(cxPx / width, 0.12, 0.88),
          cy: clamp((faceTopY + faceBotY) / 2 / height, 0.12, 0.88),
          radiusX: clamp(((rawSpan / width) * 0.5), 0.08, 0.44),
          radiusY: clamp((((faceBotY - faceTopY) / height) * 0.5), 0.08, 0.44),
          angleDeg: 0,
          source: 'alpha',
        }
      }

      // Silhouette fallback when lighting/color is non-standard (e.g. monochrome test sprite)
      const bw = fgW / width
      const bh = fgH / height
      const cx = (fgMinX + fgMaxX + 1) / 2 / width
      const headRatio = bh > bw * 1.25 ? 0.38 : 0.52
      return {
        cx: clamp(cx, 0.12, 0.88),
        cy: clamp(fgMinY / height + bh * headRatio, 0.12, 0.88),
        radiusX: clamp(bw * 0.4, 0.1, 0.45),
        radiusY: clamp(Math.min(bh * 0.42, bw * 0.46), 0.1, 0.45),
        angleDeg: 0,
        source: 'alpha',
      }
    }
  }

  // Case 2: Standard full-frame opaque portrait -> YCbCr skin-tone weighted region
  let weightSum = 0
  let sumX = 0
  let sumY = 0
  let skinPixels = 0

  const weights = new Float32Array(total)
  for (let y = 0, idx = 0; y < height; y++) {
    const ny = y / height
    const verticalBias = Math.exp(-Math.pow((ny - 0.45) / 0.38, 2))
    for (let x = 0; x < width; x++, idx++) {
      const p = idx * 4
      if (rgba[p + 3]! < 24) continue
      const r = rgba[p]!
      const g = rgba[p + 1]!
      const b = rgba[p + 2]!
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
      const luma = 0.299 * r + 0.587 * g + 0.114 * b

      if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && luma >= 65 && luma <= 245) {
        const nx = x / width
        const centerBias = Math.exp(-Math.pow((nx - 0.5) / 0.42, 2)) * verticalBias
        const w = 0.25 + 0.75 * centerBias
        weights[idx] = w
        weightSum += w
        sumX += nx * w
        sumY += ny * w
        skinPixels++
      }
    }
  }

  const skinRatio = skinPixels / total
  if (weightSum <= 0 || skinRatio < 0.025 || skinRatio > 0.88) {
    return defaultFaceAnchor()
  }

  const cx = sumX / weightSum
  const cy = sumY / weightSum

  let varX = 0
  let varY = 0
  for (let y = 0, idx = 0; y < height; y++) {
    const dy = y / height - cy
    for (let x = 0; x < width; x++, idx++) {
      const w = weights[idx]!
      if (!w) continue
      const dx = x / width - cx
      varX += w * dx * dx
      varY += w * dy * dy
    }
  }

  const stdX = Math.sqrt(varX / weightSum)
  const stdY = Math.sqrt(varY / weightSum)
  const radiusX = clamp(stdX * 1.65, 0.12, 0.42)
  const radiusY = clamp(stdY * 1.7, 0.14, 0.44)

  return {
    cx: clamp(cx, 0.15, 0.85),
    cy: clamp(cy, 0.15, 0.85),
    radiusX,
    radiusY,
    angleDeg: 0,
    source: 'skin',
  }
}

/**
 * Computes the optimal face anchor for a photo:
 * 1. Runs downsampled pixel/silhouette analysis first so pre-cutout baby heads (with thick bangs
 *    or protruding ears) anchor tightly to the true skin face core.
 * 2. Consults browser-native FaceDetector (when available) for roll angle (`angleDeg`) and for
 *    complex cluttered-background photos where pixel skin segmentation falls back to default.
 */
export async function detectFaceAnchor(
  source: HTMLImageElement | HTMLCanvasElement,
): Promise<FaceAnchor> {
  const width = 'naturalWidth' in source ? source.naturalWidth : source.width
  const height = 'naturalHeight' in source ? source.naturalHeight : source.height
  if (width < 2 || height < 2) return defaultFaceAnchor()

  let pixelEstimate: FaceAnchor | null = null
  if (typeof document !== 'undefined') {
    const maxSide = 192
    const scale = Math.min(1, maxSide / Math.max(width, height))
    const w = Math.max(16, Math.round(width * scale))
    const h = Math.max(16, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (ctx) {
      try {
        ctx.drawImage(source, 0, 0, w, h)
        const pixels = ctx.getImageData(0, 0, w, h).data
        pixelEstimate = estimateFaceAnchorFromPixels(pixels, w, h)
      } catch {
        pixelEstimate = null
      } finally {
        canvas.width = 0
        canvas.height = 0
      }
    }
  }

  let nativeAnchor: FaceAnchor | null = null
  const globalDetector = (globalThis as { FaceDetector?: NativeFaceDetectorCtor }).FaceDetector
  if (typeof globalDetector === 'function') {
    try {
      const detector = new globalDetector({ fastMode: true, maxDetectedFaces: 1 })
      const faces = await detector.detect(source)
      const face = faces[0]
      if (face && face.boundingBox.width > 0 && face.boundingBox.height > 0) {
        const box = face.boundingBox
        let angleDeg = 0
        const eyes = (face.landmarks ?? []).filter((lm) => lm.type === 'eye' && lm.locations?.length)
        if (eyes.length >= 2) {
          const p0 = eyes[0]!.locations![0]!
          const p1 = eyes[1]!.locations![0]!
          const left = p0.x <= p1.x ? p0 : p1
          const right = p0.x <= p1.x ? p1 : p0
          if (right.x - left.x > 4) {
            angleDeg = clamp((Math.atan2(right.y - left.y, right.x - left.x) * 180) / Math.PI, -25, 25)
          }
        }
        nativeAnchor = {
          cx: clamp((box.x + box.width / 2) / width, 0.1, 0.9),
          cy: clamp((box.y + box.height / 2) / height, 0.1, 0.9),
          radiusX: clamp((box.width / width) * 0.48, 0.08, 0.45),
          radiusY: clamp((box.height / height) * 0.48, 0.08, 0.45),
          angleDeg,
          source: 'native',
        }
      }
    } catch {
      // Shape Detection API may be disabled or unsupported; ignore cleanly.
    }
  }

  // For isolated cutout heads (`alpha`), pixel skin-core bounds are strictly tighter & ear-free;
  // enrich with native eye roll angle if available.
  if (pixelEstimate?.source === 'alpha') {
    return {
      ...pixelEstimate,
      angleDeg: nativeAnchor?.angleDeg ?? pixelEstimate.angleDeg,
    }
  }

  if (nativeAnchor) return nativeAnchor
  return pixelEstimate ?? defaultFaceAnchor()
}

/**
 * Pure deterministic transform calculator mapping a source face anchor into a headwear slot's
 * pixel coordinate space, combining global adjustments, slot natural tilt, and per-slot overrides.
 */
export function computeSlotFacePlacement(
  sourceSize: { width: number; height: number },
  slotSize: { width: number; height: number },
  anchor: FaceAnchor,
  globalAdjust: GlobalFaceAdjust,
  slot: Pick<FacePackSlot, 'kind' | 'faceWindow' | 'headTiltDeg'>,
  slotOverride: SlotTransformOverride,
  detectedHole?: NormalizedFaceWindow | null,
): SlotFacePlacement {
  const win = slot.kind === 'full-hood' && detectedHole ? detectedHole : slot.faceWindow
  const winW = Math.max(1, win.w * slotSize.width)
  const winH = Math.max(1, win.h * slotSize.height)

  const anchorFaceW = Math.max(1, anchor.radiusX * 2 * sourceSize.width)
  const anchorFaceH = Math.max(1, anchor.radiusY * 2 * sourceSize.height)

  // Calibrated bleed leaves natural breathing room so full bangs and rounded chin sit comfortably inside each opening.
  const bleed =
    slot.kind === 'full-hood'
      ? 1.05
      : slot.kind === 'open-hood'
        ? 1.04
        : slot.kind === 'hat-beard'
          ? 1.04
          : 1.02
  const baseScale = Math.max(winW / anchorFaceW, winH / anchorFaceH) * bleed
  const finalScale = Math.max(0.05, baseScale * globalAdjust.scale * slotOverride.scale)

  const targetX = win.cx * slotSize.width + (globalAdjust.dx + slotOverride.dx) * winW
  const targetY = win.cy * slotSize.height + (globalAdjust.dy + slotOverride.dy) * winH
  const rotationDeg = slot.headTiltDeg + slotOverride.rotationDeg - anchor.angleDeg

  return {
    targetX,
    targetY,
    anchorSrcX: anchor.cx * sourceSize.width,
    anchorSrcY: anchor.cy * sourceSize.height,
    scale: finalScale,
    rotationRad: (rotationDeg * Math.PI) / 180,
    window: win,
  }
}
