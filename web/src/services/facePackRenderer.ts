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
import { applySoftOvalMask } from './facePackMask'
import { getLitPortraitSource } from './portraitLighting'
import { imageHasTransparentBackground } from './faceCutoutClient'
import { canvasPng, tiledCanvasPng, type LocalImage } from './studioImage'
import { drawStudioFooter, numberedPaper } from './studioNumbering'
import { drawPreviewWatermark, type PreviewWatermark } from './studioWatermark'

export interface SlotPhotoEntry {
  photo: LocalImage
  anchor: FaceAnchor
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
 * when footer numbering is enabled (matches `numberedPaper` + `drawStudioFooter`).
 */
export function computeSheetContentRect(
  canvasWidth: number,
  canvasHeight: number,
  paper: PaperSize,
  numberingEnabled: boolean,
): PixelRect {
  const totalPaper = numberedPaper(paper, numberingEnabled)
  const contentWidth = (paper.widthMm / totalPaper.widthMm) * canvasWidth
  const contentHeight = (paper.heightMm / totalPaper.heightMm) * canvasHeight

  // Keep the sheet's natural pack aspect ratio centered inside the paper content area
  // so switching between A5 / A4 / A6 / custom paper never stretches headwear or faces.
  const marginX = contentWidth * 0.02
  const marginY = contentHeight * 0.02
  const usableW = Math.max(1, contentWidth - marginX * 2)
  const usableH = Math.max(1, contentHeight - marginY * 2)

  return { x: marginX, y: marginY, w: usableW, h: usableH }
}

/**
 * Computes a square (1:1) pixel rect centered within the slot's grid cell inside `contentRect`.
 * Keeping props square preserves natural aspect ratio of both procedural and formal PNG headwear.
 */
export function computeSlotPixelRect(slot: FacePackSlot, contentRect: PixelRect): PixelRect {
  const cellX = contentRect.x + slot.box.x * contentRect.w
  const cellY = contentRect.y + slot.box.y * contentRect.h
  const cellW = slot.box.w * contentRect.w
  const cellH = slot.box.h * contentRect.h
  const side = Math.min(cellW, cellH)
  return {
    x: cellX + (cellW - side) / 2,
    y: cellY + (cellH - side) / 2,
    w: side,
    h: side,
  }
}

/**
 * Hit-tests canvas pixel coordinates against all slots in the pack.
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
  const contentRect = computeSheetContentRect(canvasWidth, canvasHeight, paper, numberingEnabled)
  for (let i = pack.slots.length - 1; i >= 0; i--) {
    const slot = pack.slots[i]!
    const rect = computeSlotPixelRect(slot, contentRect)
    if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) {
      return slot
    }
  }
  return null
}

function drawInnerHoleShadow(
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
  ctx.translate(cx, cy)
  ctx.scale(rx, ry)
  const grad = ctx.createRadialGradient(0, -0.04, 0.72, 0, 0, 1.06)
  grad.addColorStop(0, 'rgba(30, 18, 12, 0)')
  grad.addColorStop(0.76, `rgba(30, 18, 12, ${(0.08 * intensity).toFixed(3)})`)
  grad.addColorStop(1, `rgba(25, 14, 10, ${(0.34 * intensity).toFixed(3)})`)
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(0, 0, 1.06, 0, Math.PI * 2)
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
  ctx.fillStyle = 'rgba(241, 245, 249, 0.14)'
  ctx.beginPath()
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.45)'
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

  // Layer 1: Face photo transformed into slot face window + anti-leak clip mask
  if (entry) {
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

    // Anti-leak masking by headwear type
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
    } else if (slot.kind === 'hat-beard') {
      // Soft cheek oval prevents rectangular left/right corners from protruding between hat & beard.
      const hasAlpha = imageHasTransparentBackground(entry.photo.image)
      if (!hasAlpha) {
        applySoftOvalMask(
          bctx,
          effectiveWindow.cx * bufW,
          effectiveWindow.cy * bufH,
          effectiveWindow.w * bufW * 0.56,
          effectiveWindow.h * bufH * 0.62,
          0.16,
        )
      }
    } else if (slot.kind === 'top-hat') {
      // If user applied AI cutout or uploaded a transparent head PNG, preserve exact natural chin!
      // Otherwise apply a soft round baby-head oval mask so it never shows a square crop.
      const hasAlpha = imageHasTransparentBackground(entry.photo.image)
      if (!hasAlpha) {
        applySoftOvalMask(
          bctx,
          effectiveWindow.cx * bufW,
          effectiveWindow.cy * bufH,
          effectiveWindow.w * bufW * 0.52,
          effectiveWindow.h * bufH * 0.54,
          0.14,
        )
      }
    }

    // Layer 2: Soft inner plush shadow around the face hole for realistic depth
    if (innerShadowEnabled && slot.kind === 'full-hood' && slot.innerShadow > 0) {
      drawInnerHoleShadow(bctx, bufW, bufH, effectiveWindow, slot.innerShadow)
    }
  } else if (previewMode) {
    drawSlotPlaceholderGuide(bctx, bufW, bufH, effectiveWindow)
  }

  // Layer 3: Headwear foreground prop PNG on top
  if (asset) {
    bctx.drawImage(asset.source, 0, 0, bufW, bufH)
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

  const contentRect = computeSheetContentRect(width, height, paper, numberingEnabled)

  for (const slot of pack.slots) {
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
      previewMode,
    )
    context.drawImage(buffer, rect.x, rect.y, rect.w, rect.h)
    buffer.width = 0
    buffer.height = 0

    // Interactive preview overlays (never drawn during export)
    if (previewMode) {
      const isSelected = selectedSlotId === slot.id
      const isHovered = hoveredSlotId === slot.id
      const hasCustomPhoto = Boolean(slotEntries[slot.id])

      if (isSelected || isHovered) {
        context.save()
        context.strokeStyle = isSelected ? '#ec4899' : 'rgba(244, 114, 182, 0.72)'
        context.lineWidth = Math.max(2, width * 0.0026)
        if (!isSelected) context.setLineDash([6, 4])
        const pad = Math.max(2, width * 0.003)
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
