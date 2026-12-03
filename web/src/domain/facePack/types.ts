export type FaceSlotKind = 'full-hood' | 'open-hood' | 'hat-beard' | 'top-hat' | 'decor'

export type CheekOverlayKind = 'none' | 'snowflakes'

export interface NormalizedRect {
  x: number
  y: number
  w: number
  h: number
}

export interface NormalizedFaceWindow {
  cx: number
  cy: number
  w: number
  h: number
}

export type FaceAnchorSource = 'native' | 'alpha' | 'skin' | 'default' | 'manual'

export interface FaceAnchor {
  /** Normalized face center X (0..1 of source image width). */
  cx: number
  /** Normalized face center Y (0..1 of source image height). */
  cy: number
  /** Normalized face half-width (0..0.5 of source image width). */
  radiusX: number
  /** Normalized face half-height (0..0.5 of source image height). */
  radiusY: number
  /** Estimated or manual face roll angle in degrees. */
  angleDeg: number
  /** Origin of this anchor estimate. */
  source?: FaceAnchorSource
}

export interface GlobalFaceAdjust {
  /** Global face scale multiplier (default 1). */
  scale: number
  /** Global horizontal offset relative to target face window width (-0.5..0.5). */
  dx: number
  /** Global vertical offset relative to target face window height (-0.5..0.5). */
  dy: number
}

export interface SlotTransformOverride {
  /** Per-slot scale multiplier (default 1). */
  scale: number
  /** Per-slot horizontal offset relative to target face window width (-0.6..0.6). */
  dx: number
  /** Per-slot vertical offset relative to target face window height (-0.6..0.6). */
  dy: number
  /** Per-slot additional rotation in degrees. */
  rotationDeg: number
}

export interface FacePackSlot {
  id: string
  label: string
  kind: FaceSlotKind
  row: number
  col: number
  /** Placement box inside the sheet content area (normalized 0..1). */
  box: NormalizedRect
  /** Default face window inside the slot box (normalized 0..1). */
  faceWindow: NormalizedFaceWindow
  /** Built-in natural head tilt for this headwear in degrees. */
  headTiltDeg: number
  /** Soft inner shadow intensity around the face hole (0..1). */
  innerShadow: number
  /** Drop-in transparent PNG path under public/face-packs/... */
  assetUrl: string
  /** Optional stacking order on the sheet (higher renders on top, default 0). */
  zIndex?: number
  /** Optional decorative overlay rendered over the cheeks. */
  cheekOverlay?: CheekOverlayKind
  /** Short operator hint shown in the slot inspector. */
  note?: string
}

export interface FacePackDefinition {
  id: string
  name: string
  subtitle: string
  defaultPaperWidthMm: number
  defaultPaperHeightMm: number
  /** Native template sheet width / height ratio to preserve exact prop proportions across papers. */
  sheetAspectRatio?: number
  slots: FacePackSlot[]
}

export interface HeadwearMaskAnalysis {
  width: number
  height: number
  /** 255 for pixels allowed to show the face photo, 0 for exterior transparent region. */
  clipMaskAlpha: Uint8Array
  /** Automatically detected interior face hole bounds (normalized 0..1), if enclosed. */
  holeBounds: NormalizedFaceWindow | null
  exteriorPixelCount: number
  holePixelCount: number
}

export interface SlotResolvedAsset {
  slotId: string
  source: HTMLImageElement | HTMLCanvasElement
  width: number
  height: number
  isCustomAsset: boolean
  isPlaceholder: boolean
  clipMaskCanvas: HTMLCanvasElement | null
  detectedHole: NormalizedFaceWindow | null
}

export function defaultFaceAnchor(): FaceAnchor {
  return { cx: 0.5, cy: 0.44, radiusX: 0.25, radiusY: 0.3, angleDeg: 0, source: 'default' }
}

export function defaultGlobalFaceAdjust(): GlobalFaceAdjust {
  return { scale: 1, dx: 0, dy: 0 }
}

export function defaultSlotOverride(): SlotTransformOverride {
  return { scale: 1, dx: 0, dy: 0, rotationDeg: 0 }
}
