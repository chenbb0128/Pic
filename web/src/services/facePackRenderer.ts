import type { PaperSize } from '../domain/studio/layout'
import { DIRECT_CANVAS_MAX_PIXELS, exportSize } from '../domain/studio/exportSize'
import {
  defaultFaceAnchor,
  defaultGlobalFaceAdjust,
  defaultSlotOverride,
  type FaceAnchor,
  type FacePackDefinition,
  type FacePackSlot,
  type GlobalFaceAdjust,
  type SlotResolvedAsset,
  type SlotTransformOverride,
} from '../domain/facePack/types'
import { computeSlotFacePlacement } from './faceAnchor'
import {
  applyHatBeardEarPreservingMask,
  applyLowerChinOvalMask,
  applySoftOvalMask,
  applyTopHatEarPreservingMask,
} from './facePackMask'
import { getLitPortraitSource } from './portraitLighting'
import { imageHasTransparentBackground } from './faceCutoutClient'
import { canvasPng, tiledCanvasPng, type LocalImage } from './studioImage'
import { drawStudioFooter, numberedPaper } from './studioNumbering'
import { drawPreviewWatermark, type PreviewWatermark } from './studioWatermark'

export interface SlotPhotoEntry {
  photo: LocalImage
  anchor: FaceAnchor
  initialAnchor?: FaceAnchor
}

export interface PixelRect {
  x: number
  y: number
  w: number
  h: number
}

export interface RenderFacePackOptions {
  pack: FacePackDefinition
  paper: PaperSize
  primaryEntry: SlotPhotoEntry | null
  slotEntries: Record<string, SlotPhotoEntry | undefined>
  slotAssets: Record<string, SlotResolvedAsset | undefined>
  globalAdjust?: GlobalFaceAdjust
  slotOverrides?: Record<string, SlotTransformOverride | undefined>
  lightingStrength?: number
  innerShadowEnabled?: boolean
  cheekStickersEnabled?: boolean
  blushStrength?: number
  numberingEnabled?: boolean
  footerText?: string
  previewMode?: boolean
  selectedSlotId?: string | null
  hoveredSlotId?: string | null
  watermark?: PreviewWatermark
}

export interface ExportFacePackOptions extends Omit<RenderFacePackOptions, 'previewMode' | 'selectedSlotId' | 'hoveredSlotId' | 'watermark'> {
  dpi: number
  onProgress?: (completedRows: number, totalRows: number) => void
}

/**
 * Computes the content area inside the output canvas, reserving the 3mm numbering strip
 * when footer numbering is enabled, and containing `sheetAspectRatio` (if specified) so
 * template proportions never stretch across A5 / A4 / A6 / custom papers.
 */
export function computeSheetContentRect(
  canvasWidth: number,
  canvasHeight: number,
  paper: PaperSize,
  numberingEnabled: boolean,
  sheetAspectRatio?: number,
): PixelRect {
  const totalPaper = numberedPaper(paper, numberingEnabled)
  const contentWidth = (paper.widthMm / totalPaper.widthMm) * canvasWidth
  const contentHeight = (paper.heightMm / totalPaper.heightMm) * canvasHeight

  const marginX = contentWidth * 0.012
  const marginY = contentHeight * 0.012
  const usableW = Math.max(1, contentWidth - marginX * 2)
  const usableH = Math.max(1, contentHeight - marginY * 2)

  if (sheetAspectRatio && Number.isFinite(sheetAspectRatio) && sheetAspectRatio > 0) {
    const scale = Math.min(usableW / sheetAspectRatio, usableH)
    const fitW = scale * sheetAspectRatio
    const fitH = scale
    return {
      x: marginX + (usableW - fitW) / 2,
      y: marginY + (usableH - fitH) / 2,
      w: fitW,
      h: fitH,
    }
  }

  return { x: marginX, y: marginY, w: usableW, h: usableH }
}

/**
 * Computes the exact pixel rect of a slot inside `contentRect`, preserving its native
 * template bounding-box proportions.
 */
export function computeSlotPixelRect(slot: FacePackSlot, contentRect: PixelRect): PixelRect {
  return {
    x: contentRect.x + slot.box.x * contentRect.w,
    y: contentRect.y + slot.box.y * contentRect.h,
    w: slot.box.w * contentRect.w,
    h: slot.box.h * contentRect.h,
  }
}

/**
 * Hit-tests canvas pixel coordinates against all slots in the pack.
 * Tests face slots first so decorative items don't steal clicks.
 */
export function hitTestFacePackSlot(
  x: number,
  y: number,
  canvasWidth: number,
  canvasHeight: number,
  pack: FacePackDefinition,
  paper: PaperSize,
  numberingEnabled: boolean,
): FacePackSlot | null {
  const contentRect = computeSheetContentRect(
    canvasWidth,
    canvasHeight,
    paper,
    numberingEnabled,
    pack.sheetAspectRatio,
  )
  const ordered = [
    ...pack.slots.filter((slot) => slot.kind !== 'decor'),
    ...pack.slots.filter((slot) => slot.kind === 'decor'),
  ]
  for (const slot of ordered) {
    const rect = computeSlotPixelRect(slot, contentRect)
    if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) {
      return slot
    }
  }
  return null
}

/**
 * Casts a true 3D contact shadow from the headwear's own alpha contour onto ONLY the underlying
 * baby face/hair pixels (`source-atop`), leaving the outer transparent background 100% untouched!
 */
function drawPropContactShadowOnFace(
  ctx: CanvasRenderingContext2D,
  propSource: HTMLImageElement | HTMLCanvasElement,
  bufW: number,
  bufH: number,
  intensity: number,
): void {
  if (intensity <= 0) return
  ctx.save()
  ctx.globalCompositeOperation = 'source-atop'
  const alpha = Math.min(0.65, 0.82 * intensity)
  ctx.shadowColor = `rgba(18, 9, 5, ${alpha.toFixed(3)})`
  ctx.shadowBlur = Math.max(2.5, bufW * 0.034)
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = Math.max(1.2, bufH * 0.014)
  ctx.drawImage(propSource, 0, 0, bufW, bufH)
  ctx.restore()
}

function drawInnerHoleVignette(
  ctx: CanvasRenderingContext2D,
  slotW: number,
  slotH: number,
  win: { cx: number; cy: number; w: number; h: number },
  intensity: number,
): void {
  if (intensity <= 0) return
  const cx = win.cx * slotW
  const cy = win.cy * slotH
  const rx = Math.max(4, (win.w * slotW) / 2)
  const ry = Math.max(4, (win.h * slotH) / 2)
  ctx.save()
  ctx.globalCompositeOperation = 'source-atop'
  ctx.translate(cx, cy)
  ctx.scale(rx, ry)
  const grad = ctx.createRadialGradient(0, 0.04, 0.68, 0, 0, 1.05)
  grad.addColorStop(0, 'rgba(28, 14, 10, 0)')
  grad.addColorStop(0.78, `rgba(28, 14, 10, ${(0.06 * intensity).toFixed(3)})`)
  grad.addColorStop(1, `rgba(22, 10, 6, ${(0.24 * intensity).toFixed(3)})`)
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(0, 0, 1.05, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function drawRosyCheekBlush(
  ctx: CanvasRenderingContext2D,
  bufW: number,
  bufH: number,
  win: { cx: number; cy: number; w: number; h: number },
  alpha: number,
): void {
  if (alpha <= 0.005) return
  const cy = (win.cy + win.h * 0.09) * bufH
  const rx = Math.max(4, win.w * bufW * 0.145)
  const ry = Math.max(3, win.h * bufH * 0.105)
  const leftX = (win.cx - win.w * 0.255) * bufW
  const rightX = (win.cx + win.w * 0.255) * bufW

  ctx.save()
  ctx.globalCompositeOperation = 'source-atop'
  for (const cx of [leftX, rightX]) {
    ctx.save()
    ctx.translate(cx, cy)
    ctx.scale(rx, ry)
    const grad = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1)
    grad.addColorStop(0, `rgba(255, 112, 136, ${alpha.toFixed(3)})`)
    grad.addColorStop(0.55, `rgba(255, 128, 148, ${(alpha * 0.5).toFixed(3)})`)
    grad.addColorStop(1, 'rgba(255, 128, 148, 0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(0, 0, 1, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }
  ctx.restore()
}

function drawCheekSnowflake(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.save()
  ctx.translate(x, y)
  // Soft pink halo behind snowflake matching reference image
  const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.65)
  halo.addColorStop(0, 'rgba(255, 148, 172, 0.42)')
  halo.addColorStop(1, 'rgba(255, 148, 172, 0)')
  ctx.fillStyle = halo
  ctx.beginPath()
  ctx.arc(0, 0, r * 1.65, 0, Math.PI * 2)
  ctx.fill()

  ctx.strokeStyle = 'rgba(255, 245, 248, 0.95)'
  ctx.lineWidth = Math.max(1.1, r * 0.2)
  ctx.lineCap = 'round'
  for (let i = 0; i < 6; i++) {
    ctx.rotate(Math.PI / 3)
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(0, -r)
    // Tiny crystal branches
    ctx.moveTo(0, -r * 0.58)
    ctx.lineTo(-r * 0.24, -r * 0.8)
    ctx.moveTo(0, -r * 0.58)
    ctx.lineTo(r * 0.24, -r * 0.8)
    ctx.stroke()
  }
  ctx.fillStyle = '#fbcfe8'
  ctx.beginPath()
  ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function drawSlotPlaceholderGuide(
  ctx: CanvasRenderingContext2D,
  slotW: number,
  slotH: number,
  win: { cx: number; cy: number; w: number; h: number },
): void {
  const cx = win.cx * slotW
  const cy = win.cy * slotH
  const rx = Math.max(6, (win.w * slotW) / 2)
  const ry = Math.max(6, (win.h * slotH) / 2)
  ctx.save()
  ctx.fillStyle = 'rgba(241, 245, 249, 0.12)'
  ctx.beginPath()
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.4)'
  ctx.setLineDash([Math.max(3, slotW * 0.018), Math.max(3, slotW * 0.014)])
  ctx.lineWidth = Math.max(1.2, slotW * 0.008)
  ctx.stroke()
  ctx.restore()
}

function renderSingleSlotToBuffer(
  slot: FacePackSlot,
  bufW: number,
  bufH: number,
  entry: SlotPhotoEntry | null,
  asset: SlotResolvedAsset | undefined,
  globalAdjust: GlobalFaceAdjust,
  override: SlotTransformOverride,
  lightingStrength: number,
  innerShadowEnabled: boolean,
  cheekStickersEnabled: boolean,
  blushStrength: number,
  previewMode: boolean,
): HTMLCanvasElement {
  const buffer = document.createElement('canvas')
  buffer.width = bufW
  buffer.height = bufH
  const bctx = buffer.getContext('2d')
  if (!bctx) return buffer
  bctx.imageSmoothingEnabled = true
  bctx.imageSmoothingQuality = 'high'

  if (slot.kind === 'decor') {
    if (asset) {
      bctx.drawImage(asset.source, 0, 0, bufW, bufH)
    }
    return buffer
  }

  const effectiveWindow = slot.kind === 'full-hood' && asset?.detectedHole ? asset.detectedHole : slot.faceWindow

  // Layer 1: Dark interior hood/hair backing + Face photo + Ear-preserving anti-leak mask
  if (entry) {
    const hasAlpha = imageHasTransparentBackground(entry.photo.image)

    // Dark interior backing inside enclosed hoods (`full-hood`), upper curly arch of `open-hood`,
    // and right beneath the arched white fur brim of `top-hat` / `hat-beard` so cutout heads never
    // show tiny white/checkerboard gaps at the upper temples when printed on white transfer paper.
    if (hasAlpha) {
      bctx.save()
      bctx.fillStyle = '#1b1311'
      bctx.beginPath()
      if (slot.kind === 'open-hood') {
        bctx.ellipse(
          effectiveWindow.cx * bufW,
          (effectiveWindow.cy - effectiveWindow.h * 0.08) * bufH,
          effectiveWindow.w * bufW * 0.62,
          effectiveWindow.h * bufH * 0.44,
          0,
          0,
          Math.PI * 2,
        )
      } else if (slot.kind === 'top-hat' || slot.kind === 'hat-beard') {
        bctx.ellipse(
          effectiveWindow.cx * bufW,
          (effectiveWindow.cy - effectiveWindow.h * 0.22) * bufH,
          effectiveWindow.w * bufW * 0.51,
          effectiveWindow.h * bufH * 0.26,
          0,
          0,
          Math.PI * 2,
        )
      } else {
        bctx.ellipse(
          effectiveWindow.cx * bufW,
          effectiveWindow.cy * bufH,
          effectiveWindow.w * bufW * 0.56,
          effectiveWindow.h * bufH * 0.56,
          0,
          0,
          Math.PI * 2,
        )
      }
      bctx.fill()
      bctx.restore()
    }

    const litSource = getLitPortraitSource(entry.photo.image, lightingStrength)
    const placement = computeSlotFacePlacement(
      { width: entry.photo.width, height: entry.photo.height },
      { width: bufW, height: bufH },
      entry.anchor ?? defaultFaceAnchor(),
      globalAdjust,
      slot,
      override,
      asset?.detectedHole,
    )

    bctx.save()
    bctx.translate(placement.targetX, placement.targetY)
    bctx.rotate(placement.rotationRad)
    bctx.scale(placement.scale, placement.scale)
    bctx.drawImage(litSource, -placement.anchorSrcX, -placement.anchorSrcY)
    bctx.restore()

    // Anti-leak masking by headwear type (preserving real baby ears on open/hat styles!)
    if (slot.kind === 'full-hood') {
      if (asset?.clipMaskCanvas) {
        bctx.save()
        bctx.globalCompositeOperation = 'destination-in'
        bctx.drawImage(asset.clipMaskCanvas, 0, 0, bufW, bufH)
        bctx.restore()
      } else {
        applySoftOvalMask(
          bctx,
          effectiveWindow.cx * bufW,
          effectiveWindow.cy * bufH,
          effectiveWindow.w * bufW * 0.56,
          effectiveWindow.h * bufH * 0.56,
          0.1,
        )
      }
    } else if (slot.kind === 'open-hood') {
      if (asset?.clipMaskCanvas) {
        bctx.save()
        bctx.globalCompositeOperation = 'destination-in'
        bctx.drawImage(asset.clipMaskCanvas, 0, 0, bufW, bufH)
        bctx.restore()
      }
      if (!hasAlpha) {
        applyLowerChinOvalMask(
          bctx,
          bufW,
          bufH,
          effectiveWindow.cx * bufW,
          effectiveWindow.cy * bufH,
          effectiveWindow.w * bufW * 0.58,
          effectiveWindow.h * bufH * 0.56,
          0.76,
          0.12,
        )
      }
    } else if (slot.kind === 'hat-beard') {
      if (hasAlpha) {
        applyHatBeardEarPreservingMask(
          bctx,
          bufW,
          bufH,
          effectiveWindow.cx * bufW,
          effectiveWindow.cy * bufH,
          effectiveWindow.w * bufW * 0.54,
          effectiveWindow.h * bufH * 0.58,
        )
      } else {
        applySoftOvalMask(
          bctx,
          effectiveWindow.cx * bufW,
          effectiveWindow.cy * bufH,
          effectiveWindow.w * bufW * 0.56,
          effectiveWindow.h * bufH * 0.59,
          0.12,
        )
      }
    } else if (slot.kind === 'top-hat') {
      if (hasAlpha) {
        applyTopHatEarPreservingMask(
          bctx,
          bufW,
          bufH,
          effectiveWindow.cx * bufW,
          effectiveWindow.cy * bufH,
          effectiveWindow.w * bufW * 0.52,
          effectiveWindow.h * bufH * 0.54,
        )
      } else {
        applySoftOvalMask(
          bctx,
          effectiveWindow.cx * bufW,
          effectiveWindow.cy * bufH,
          effectiveWindow.w * bufW * 0.55,
          effectiveWindow.h * bufH * 0.55,
          0.12,
        )
      }
    }

    // Optional soft rosy baby cheek blush (extra festive glow on snowflake beard slot)
    const baseBlush = Math.max(0, Math.min(100, blushStrength)) / 100
    const slotBlushAlpha =
      slot.cheekOverlay === 'snowflakes' && cheekStickersEnabled
        ? Math.max(0.22, baseBlush * 0.34)
        : baseBlush * 0.2
    drawRosyCheekBlush(bctx, bufW, bufH, effectiveWindow, slotBlushAlpha)

    // Layer 2: True 3D contact shadow cast from the headwear rim onto bangs & cheeks!
    if (innerShadowEnabled && slot.innerShadow > 0) {
      if (asset) {
        drawPropContactShadowOnFace(bctx, asset.source, bufW, bufH, slot.innerShadow)
      }
      if (slot.kind === 'full-hood') {
        drawInnerHoleVignette(bctx, bufW, bufH, effectiveWindow, slot.innerShadow)
      }
    }
  } else if (previewMode) {
    drawSlotPlaceholderGuide(bctx, bufW, bufH, effectiveWindow)
  }

  // Layer 3: High-res 2x headwear foreground prop PNG on top
  if (asset) {
    bctx.drawImage(asset.source, 0, 0, bufW, bufH)
  }

  // Layer 4: Delicate crystal cheek snowflake stickers on `r3c2-santa-beard-snow`
  if (entry && cheekStickersEnabled && slot.cheekOverlay === 'snowflakes' && asset && !asset.isPlaceholder) {
    const r = Math.max(2.6, Math.min(bufW, bufH) * 0.024)
    const cy = (effectiveWindow.cy + effectiveWindow.h * 0.13) * bufH
    drawCheekSnowflake(bctx, (effectiveWindow.cx - effectiveWindow.w * 0.255) * bufW, cy, r)
    drawCheekSnowflake(bctx, (effectiveWindow.cx + effectiveWindow.w * 0.255) * bufW, cy, r)
  }

  return buffer
}

/**
 * Renders the full 4×3 headwear sticker sheet onto `context` at any resolution
 * (works for both interactive preview and 300/600 DPI direct or tiled export).
 */
export function renderFacePackSheet(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: RenderFacePackOptions,
): void {
  const {
    pack,
    paper,
    primaryEntry,
    slotEntries,
    slotAssets,
    globalAdjust = defaultGlobalFaceAdjust(),
    slotOverrides = {},
    lightingStrength = 15,
    innerShadowEnabled = true,
    cheekStickersEnabled = true,
    blushStrength = 30,
    numberingEnabled = false,
    footerText = '',
    previewMode = false,
    selectedSlotId = null,
    hoveredSlotId = null,
    watermark,
  } = options

  context.save()
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'

  const contentRect = computeSheetContentRect(
    width,
    height,
    paper,
    numberingEnabled,
    pack.sheetAspectRatio,
  )

  const orderedSlots = [...pack.slots].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))

  for (const slot of orderedSlots) {
    const rect = computeSlotPixelRect(slot, contentRect)
    const bufW = Math.max(16, Math.round(rect.w))
    const bufH = Math.max(16, Math.round(rect.h))
    const entry = slotEntries[slot.id] ?? primaryEntry
    const override = slotOverrides[slot.id] ?? defaultSlotOverride()
    const asset = slotAssets[slot.id]

    const buffer = renderSingleSlotToBuffer(
      slot,
      bufW,
      bufH,
      entry,
      asset,
      globalAdjust,
      override,
      lightingStrength,
      innerShadowEnabled,
      cheekStickersEnabled,
      blushStrength,
      previewMode,
    )
    context.drawImage(buffer, rect.x, rect.y, rect.w, rect.h)
    buffer.width = 0
    buffer.height = 0
  }

  if (previewMode) {
    for (const slot of pack.slots) {
      const rect = computeSlotPixelRect(slot, contentRect)
      const isSelected = selectedSlotId === slot.id
      const isHovered = hoveredSlotId === slot.id
      const hasCustomPhoto = Boolean(slotEntries[slot.id])

      if (isSelected || isHovered) {
        context.save()
        context.strokeStyle = isSelected ? '#ec4899' : 'rgba(244, 114, 182, 0.72)'
        context.lineWidth = Math.max(2, width * 0.0026)
        if (!isSelected) context.setLineDash([6, 4])
        const pad = Math.max(2, width * 0.002)
        context.strokeRect(rect.x - pad, rect.y - pad, rect.w + pad * 2, rect.h + pad * 2)
        context.restore()
      }

      if (hasCustomPhoto && slot.kind !== 'decor') {
        const badgeR = Math.max(7, width * 0.009)
        const bx = rect.x + rect.w - badgeR * 1.15
        const by = rect.y + badgeR * 1.15
        context.save()
        context.fillStyle = '#0ea5e9'
        context.beginPath()
        context.arc(bx, by, badgeR, 0, Math.PI * 2)
        context.fill()
        context.fillStyle = '#ffffff'
        context.font = `700 ${Math.round(badgeR * 1.15)}px sans-serif`
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillText('独', bx, by + 0.5)
        context.restore()
      }
    }
  }

  if (previewMode && watermark?.enabled) {
    drawPreviewWatermark(context, width, height, watermark)
  }

  if (numberingEnabled && footerText) {
    drawStudioFooter(context, width, height, paper, true, footerText)
  }

  context.restore()
}

/**
 * Exports a print-ready transparent PNG with embedded `pHYs` DPI metadata.
 * Automatically switches to striped tiled rendering above 40M pixels.
 */
export async function exportFacePackPng(options: ExportFacePackOptions): Promise<Blob> {
  const { paper, dpi, numberingEnabled = false, onProgress } = options
  const outputPaper = numberedPaper(paper, numberingEnabled)
  const target = exportSize(outputPaper, dpi)
  if (!target.allowed) {
    throw new Error(`导出分辨率（${target.width}×${target.height}）超过限制，请适当降低纸张尺寸或 DPI。`)
  }

  const renderOptions: RenderFacePackOptions = {
    ...options,
    previewMode: false,
    selectedSlotId: null,
    hoveredSlotId: null,
    watermark: undefined,
  }

  if (target.width * target.height > DIRECT_CANVAS_MAX_PIXELS) {
    return tiledCanvasPng(
      target.width,
      target.height,
      dpi,
      (ctx, w, h) => renderFacePackSheet(ctx, w, h, renderOptions),
      onProgress,
    )
  }

  const canvas = document.createElement('canvas')
  canvas.width = target.width
  canvas.height = target.height
  const context = canvas.getContext('2d', { alpha: true })
  if (!context) {
    throw new Error('浏览器无法创建导出画布。')
  }
  try {
    renderFacePackSheet(context, target.width, target.height, renderOptions)
    return await canvasPng(canvas, dpi)
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}
