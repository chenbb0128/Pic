import type { PaperSize, Placement } from '../domain/studio/layout'
import { DEFAULT_PAPER_MARGIN_MM } from '../domain/studio/paperBounds'
import { creativeFontCss, creativeFonts } from './creativeFonts'
import { numberedPaper } from './studioNumbering'

export type NameRowPosition = 'top' | 'bottom'

export interface StudioNameRowConfig {
  enabled: boolean
  text: string
  position: NameRowPosition
  autoCount: boolean
  count: number
  heightMm: number
  font: string
  color: string
  strokeEnabled: boolean
  strokeColor: string
}

export interface NameRowSlot {
  centerXmm: number
  yMm: number
  maxWidthMm: number
  heightMm: number
}

export const DEFAULT_NAME_ROW_FONT =
  creativeFonts.find((item) => item.id === 'marker')?.value ??
  creativeFonts[0]?.value ??
  'Arial, sans-serif'

export const DEFAULT_NAME_ROW_CONFIG: StudioNameRowConfig = {
  enabled: false,
  text: '',
  position: 'top',
  autoCount: true,
  count: 4,
  heightMm: 8,
  font: DEFAULT_NAME_ROW_FONT,
  color: '#262626',
  strokeEnabled: true,
  strokeColor: '#ffffff',
}

export function normalizeNameRowCount(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_NAME_ROW_CONFIG.count
  return Math.min(12, Math.max(1, Math.round(value)))
}

export function normalizeNameRowHeightMm(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_NAME_ROW_CONFIG.heightMm
  return Math.min(30, Math.max(3, Math.round(value * 10) / 10))
}

export function cloneNameRowConfig(config?: Partial<StudioNameRowConfig> | null): StudioNameRowConfig {
  return {
    enabled: Boolean(config?.enabled),
    text: typeof config?.text === 'string' ? config.text : DEFAULT_NAME_ROW_CONFIG.text,
    position: config?.position === 'bottom' ? 'bottom' : 'top',
    autoCount: config?.autoCount ?? DEFAULT_NAME_ROW_CONFIG.autoCount,
    count: normalizeNameRowCount(config?.count ?? DEFAULT_NAME_ROW_CONFIG.count),
    heightMm: normalizeNameRowHeightMm(config?.heightMm ?? DEFAULT_NAME_ROW_CONFIG.heightMm),
    font: typeof config?.font === 'string' && config.font.trim() ? config.font : DEFAULT_NAME_ROW_FONT,
    color: typeof config?.color === 'string' && /^#[0-9a-f]{6}$/i.test(config.color) ? config.color : DEFAULT_NAME_ROW_CONFIG.color,
    strokeEnabled: config?.strokeEnabled ?? DEFAULT_NAME_ROW_CONFIG.strokeEnabled,
    strokeColor: typeof config?.strokeColor === 'string' && /^#[0-9a-f]{6}$/i.test(config.strokeColor) ? config.strokeColor : DEFAULT_NAME_ROW_CONFIG.strokeColor,
  }
}

export function isNameRowActive(config?: StudioNameRowConfig | null): boolean {
  return Boolean(config?.enabled && config.text.trim() !== '')
}

export function nameRowGapMm(gapYmm: number): number {
  const safeGap = Number.isFinite(gapYmm) ? Math.max(0, gapYmm) : 4
  return Math.max(2, Math.min(12, safeGap))
}

export function nameRowReservedMm(config: StudioNameRowConfig | undefined | null, gapYmm: number): number {
  if (!isNameRowActive(config)) return 0
  return normalizeNameRowHeightMm(config!.heightMm) + nameRowGapMm(gapYmm)
}

export function paperForNameRowLayout(
  paper: PaperSize,
  config: StudioNameRowConfig | undefined | null,
  gapYmm: number,
): PaperSize {
  const reserved = nameRowReservedMm(config, gapYmm)
  if (reserved <= 0) return paper
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  const minUsableHeight = marginMm * 2 + 10
  if (paper.heightMm - reserved < minUsableHeight) return paper
  return { ...paper, heightMm: paper.heightMm - reserved }
}

export function shiftPlacementsForNameRow(
  placements: Placement[],
  paper: PaperSize,
  config: StudioNameRowConfig | undefined | null,
  gapYmm: number,
  direction: 1 | -1,
): Placement[] {
  if (!isNameRowActive(config) || config!.position !== 'top') return placements
  const layoutPaper = paperForNameRowLayout(paper, config, gapYmm)
  const delta = paper.heightMm - layoutPaper.heightMm
  if (delta <= 0) return placements
  return placements.map((slot) => ({ ...slot, yMm: slot.yMm + delta * direction }))
}

export function computeNameRowSlots(
  paper: PaperSize,
  placements: readonly Placement[],
  config: StudioNameRowConfig | undefined | null,
  gapYmm: number,
): NameRowSlot[] {
  if (!isNameRowActive(config)) return []
  const cfg = config!
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  const heightMm = normalizeNameRowHeightMm(cfg.heightMm)
  const gapMm = nameRowGapMm(gapYmm)
  const minX = marginMm
  const maxX = Math.max(marginMm + 1, paper.widthMm - marginMm)

  let yMm: number
  if (cfg.position === 'top') {
    if (placements.length > 0) {
      const topY = Math.min(...placements.map((slot) => slot.yMm))
      yMm = Math.max(marginMm, topY - gapMm - heightMm)
    } else {
      yMm = marginMm
    }
  } else {
    if (placements.length > 0) {
      const bottomY = Math.max(...placements.map((slot) => slot.yMm + slot.heightMm))
      yMm = Math.min(paper.heightMm - marginMm - heightMm, bottomY + gapMm)
    } else {
      yMm = Math.max(marginMm, paper.heightMm - marginMm - heightMm)
    }
  }

  if (cfg.autoCount && placements.length > 0) {
    let refRow: Placement[]
    if (cfg.position === 'top') {
      const topY = Math.min(...placements.map((slot) => slot.yMm))
      const topAnchor = placements.find((slot) => slot.yMm === topY)!
      const tol = Math.max(3, topAnchor.heightMm * 0.45)
      refRow = placements.filter((slot) => slot.yMm <= topY + tol)
    } else {
      const bottomY = Math.max(...placements.map((slot) => slot.yMm + slot.heightMm))
      const botAnchor = placements.find((slot) => slot.yMm + slot.heightMm === bottomY)!
      const tol = Math.max(3, botAnchor.heightMm * 0.45)
      refRow = placements.filter((slot) => slot.yMm + slot.heightMm >= bottomY - tol)
    }
    // Deduplicate vertically stacked columns in the reference band by x center.
    const sorted = [...refRow].sort((a, b) => a.xMm - b.xMm)
    const columns: Placement[] = []
    for (const slot of sorted) {
      const prev = columns[columns.length - 1]
      const cx = slot.xMm + slot.widthMm / 2
      if (prev && Math.abs(cx - (prev.xMm + prev.widthMm / 2)) < Math.max(2, Math.min(prev.widthMm, slot.widthMm) * 0.4)) {
        continue
      }
      columns.push(slot)
    }

    if (columns.length > 0) {
      return columns.map((slot, index) => {
        const centerXmm = slot.xMm + slot.widthMm / 2
        const prevCenter = index > 0 ? columns[index - 1]!.xMm + columns[index - 1]!.widthMm / 2 : null
        const nextCenter = index + 1 < columns.length ? columns[index + 1]!.xMm + columns[index + 1]!.widthMm / 2 : null
        const leftSpace = prevCenter !== null ? (centerXmm - prevCenter) / 2 - 1 : centerXmm - minX
        const rightSpace = nextCenter !== null ? (nextCenter - centerXmm) / 2 - 1 : maxX - centerXmm
        const halfWidth = Math.max(2, Math.min(leftSpace, rightSpace))
        return { centerXmm, yMm, maxWidthMm: halfWidth * 2, heightMm }
      })
    }
  }

  const count = normalizeNameRowCount(cfg.count)
  const spanLeft = placements.length > 0 ? Math.max(minX, Math.min(...placements.map((slot) => slot.xMm))) : minX
  const spanRight = placements.length > 0 ? Math.min(maxX, Math.max(...placements.map((slot) => slot.xMm + slot.widthMm))) : maxX
  const spanWidth = Math.max(4, spanRight - spanLeft)
  if (count === 1) {
    return [{ centerXmm: spanLeft + spanWidth / 2, yMm, maxWidthMm: spanWidth, heightMm }]
  }
  const cellWidth = spanWidth / count
  const maxWidthMm = Math.max(4, cellWidth - 2)
  return Array.from({ length: count }, (_, index) => ({
    centerXmm: spanLeft + (index + 0.5) * cellWidth,
    yMm,
    maxWidthMm,
    heightMm,
  }))
}

export function drawStudioNameRow(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  paper: PaperSize,
  numberingEnabled: boolean,
  placements: readonly Placement[],
  config: StudioNameRowConfig | undefined | null,
  gapYmm: number,
): void {
  if (!isNameRowActive(config)) return
  const cfg = config!
  const text = cfg.text.trim()
  const slots = computeNameRowSlots(paper, placements, cfg, gapYmm)
  if (!slots.length) return

  const output = numberedPaper(paper, numberingEnabled)
  const scaleX = width / output.widthMm
  const scaleY = height / output.heightMm

  context.save()
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.lineJoin = 'round'
  context.miterLimit = 2

  for (const slot of slots) {
    const basePx = Math.max(4, slot.heightMm * scaleY)
    const maxWidthPx = Math.max(4, slot.maxWidthMm * scaleX)
    let fontSizePx = basePx
    context.font = creativeFontCss(cfg.font, fontSizePx)
    const strokeFactor = cfg.strokeEnabled ? 0.18 : 0
    const measured = context.measureText(text).width + fontSizePx * strokeFactor
    if (measured > maxWidthPx && measured > 0) {
      fontSizePx = Math.max(4, fontSizePx * (maxWidthPx / measured))
      context.font = creativeFontCss(cfg.font, fontSizePx)
    }

    const cx = slot.centerXmm * scaleX
    const cy = (slot.yMm + slot.heightMm / 2) * scaleY

    if (cfg.strokeEnabled) {
      context.strokeStyle = cfg.strokeColor
      context.lineWidth = Math.max(1.5, fontSizePx * 0.18)
      context.strokeText(text, cx, cy)
    }
    context.fillStyle = cfg.color
    context.fillText(text, cx, cy)
  }

  context.restore()
}
