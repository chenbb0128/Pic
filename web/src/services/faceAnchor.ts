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

/**
 * Pure pixel-based face anchor estimator usable both in browser fallback and unit tests.
 * 1. If the image already has a transparent background (e.g. AI cutout), anchors to the
 *    upper-center head region of the opaque silhouette.
 * 2. Otherwise uses YCbCr skin-tone likelihood weighted toward portrait center.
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
  let opaqueMinX = width
  let opaqueMaxX = -1
  let opaqueMinY = height
  let opaqueMaxY = -1

  for (let y = 0, idx = 0; y < height; y++) {
    for (let x = 0; x < width; x++, idx++) {
      const a = rgba[idx * 4 + 3]!
      if (a < 24) {
        transparentCount++
      } else {
        if (x < opaqueMinX) opaqueMinX = x
        if (x > opaqueMaxX) opaqueMaxX = x
        if (y < opaqueMinY) opaqueMinY = y
        if (y > opaqueMaxY) opaqueMaxY = y
      }
    }
  }

  // Case 1: Transparent-background cutout portrait (AI cutout or user transparent PNG)
  if (transparentCount / total >= 0.12 && opaqueMaxX > opaqueMinX && opaqueMaxY > opaqueMinY) {
    const bw = (opaqueMaxX - opaqueMinX + 1) / width
    const bh = (opaqueMaxY - opaqueMinY + 1) / height
    const cx = (opaqueMinX + opaqueMaxX + 1) / 2 / width
    // If the cutout is full-body/bust (tall), bias toward upper head region; if cropped head, center it.
    const headRatio = bh > bw * 1.25 ? 0.36 : 0.48
    const cy = opaqueMinY / height + bh * headRatio
    const radiusX = clamp(bw * 0.42, 0.1, 0.46)
    const radiusY = clamp(Math.min(bh * 0.44, bw * 0.48), 0.1, 0.46)
    return {
      cx: clamp(cx, 0.12, 0.88),
      cy: clamp(cy, 0.12, 0.88),
      radiusX,
      radiusY,
      angleDeg: 0,
      source: 'alpha',
    }
  }

  // Case 2: Standard opaque photo -> YCbCr skin-tone weighted region
  let weightSum = 0
  let sumX = 0
  let sumY = 0
  let skinPixels = 0

  const weights = new Float32Array(total)
  for (let y = 0, idx = 0; y < height; y++) {
    const ny = y / height
    // Portrait bias favors upper-middle (y around 0.42) and central column (x around 0.5).
    const verticalBias = Math.exp(-Math.pow((ny - 0.42) / 0.38, 2))
    for (let x = 0; x < width; x++, idx++) {
      const p = idx * 4
      if (rgba[p + 3]! < 24) continue
      const r = rgba[p]!
      const g = rgba[p + 1]!
      const b = rgba[p + 2]!
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
      const luma = 0.299 * r + 0.587 * g + 0.114 * b

      if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && luma >= 45 && luma <= 245) {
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
 * Attempts browser-native FaceDetector first (instant on Chromium when enabled),
 * then falls back to downsampled alpha/skin-tone estimation.
 */
export async function detectFaceAnchor(
  source: HTMLImageElement | HTMLCanvasElement,
): Promise<FaceAnchor> {
  const width = source instanceof HTMLImageElement ? source.naturalWidth : source.width
  const height = source instanceof HTMLImageElement ? source.naturalHeight : source.height
  if (width < 2 || height < 2) return defaultFaceAnchor()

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
        return {
          cx: clamp((box.x + box.width / 2) / width, 0.1, 0.9),
          cy: clamp((box.y + box.height / 2) / height, 0.1, 0.9),
          radiusX: clamp((box.width / width) * 0.52, 0.08, 0.45),
          radiusY: clamp((box.height / height) * 0.52, 0.08, 0.45),
          angleDeg,
          source: 'native',
        }
      }
    } catch {
      // Shape Detection API may be disabled or unsupported for this source; fall back gracefully.
    }
  }

  if (typeof document === 'undefined') return defaultFaceAnchor()
  const maxSide = 160
  const scale = Math.min(1, maxSide / Math.max(width, height))
  const w = Math.max(16, Math.round(width * scale))
  const h = Math.max(16, Math.round(height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return defaultFaceAnchor()
  try {
    ctx.drawImage(source, 0, 0, w, h)
    const pixels = ctx.getImageData(0, 0, w, h).data
    return estimateFaceAnchorFromPixels(pixels, w, h)
  } catch {
    return defaultFaceAnchor()
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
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

  // Slight bleed factor ensures full coverage of the face opening with zero empty gaps around the rim.
  const bleed =
    slot.kind === 'full-hood'
      ? 1.16
      : slot.kind === 'open-hood'
        ? 1.13
        : slot.kind === 'hat-beard'
          ? 1.12
          : 1.08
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
