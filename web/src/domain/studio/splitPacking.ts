import { rotatedBounds } from './assetGeometry'
import type { ArrangeResult, LayoutItem, PaperSize, Placement } from './layout'
import { DEFAULT_PAPER_MARGIN_MM } from './paperBounds'

export type SplitTemplate =
  | 'top1-bottom2'
  | 'top1-bottom1'
  | 'grid-2x2'
  | 'left1-right2'
  | 'sticker-large-8'
  | 'sticker-small-18'
  | 'sticker-mini-32'
  | 'sticker-mixed-14'

export interface SplitTemplateOption {
  value: SplitTemplate
  label: string
  hint: string
  slotCount: number
  fixedSize?: boolean
}

export const SPLIT_TEMPLATES: readonly SplitTemplateOption[] = [
  { value: 'top1-bottom2', label: '上 1 下 2', hint: '上1大 + 下2小', slotCount: 3 },
  { value: 'top1-bottom1', label: '上下 2 格', hint: '上下均分 2 大', slotCount: 2 },
  { value: 'grid-2x2', label: '田字 4 格', hint: '2×2 均分 4 格', slotCount: 4 },
  { value: 'left1-right2', label: '左 1 右 2', hint: '左1大 + 右2小', slotCount: 3 },
  { value: 'sticker-large-8', label: '大号 3×3cm', hint: '8贴/张 · 2×4', slotCount: 8, fixedSize: true },
  { value: 'sticker-small-18', label: '小号 1.5×1.5cm', hint: '18贴/张 · 3×6', slotCount: 18, fixedSize: true },
  { value: 'sticker-mini-32', label: '迷你 1×1cm', hint: '32贴/张 · 4×8', slotCount: 32, fixedSize: true },
  { value: 'sticker-mixed-14', label: '混合尺寸', hint: '14贴/张 · 4大6小4迷你', slotCount: 14, fixedSize: true },
] as const

export const DEFAULT_SPLIT_TEMPLATE: SplitTemplate = 'top1-bottom2'

interface FixedRowSpec {
  cols: number
  sizeMm: number
}

const FIXED_STICKER_ROWS: Partial<Record<SplitTemplate, readonly FixedRowSpec[]>> = {
  'sticker-large-8': Array.from({ length: 4 }, () => ({ cols: 2, sizeMm: 30 })),
  'sticker-small-18': Array.from({ length: 6 }, () => ({ cols: 3, sizeMm: 15 })),
  'sticker-mini-32': Array.from({ length: 8 }, () => ({ cols: 4, sizeMm: 10 })),
  'sticker-mixed-14': [
    { cols: 2, sizeMm: 30 },
    { cols: 2, sizeMm: 30 },
    { cols: 3, sizeMm: 15 },
    { cols: 3, sizeMm: 15 },
    { cols: 4, sizeMm: 10 },
  ],
}

export interface SplitCell {
  xMm: number
  yMm: number
  widthMm: number
  heightMm: number
  rowIndex?: number
}

function fixedStickerCells(
  marginMm: number,
  innerW: number,
  innerH: number,
  rows: readonly FixedRowSpec[],
  gx: number,
  gy: number,
  autoGap: boolean,
): SplitCell[] {
  const eps = 1e-6
  const minBlockW = Math.max(...rows.map((r) => r.cols * r.sizeMm))
  const totalRowH = rows.reduce((sum, r) => sum + r.sizeMm, 0)
  if (innerW + eps < minBlockW || innerH + eps < totalRowH) return []

  let blockW: number
  let effGy: number
  if (autoGap) {
    blockW = innerW
    effGy = rows.length > 1 ? (innerH - totalRowH) / (rows.length - 1) : 0
  } else {
    const desiredBlockW = Math.max(...rows.map((r) => r.cols * r.sizeMm + Math.max(0, r.cols - 1) * gx))
    blockW = Math.min(innerW, desiredBlockW)
    const maxGy = rows.length > 1 ? (innerH - totalRowH) / (rows.length - 1) : 0
    effGy = rows.length > 1 ? Math.min(gy, maxGy) : 0
  }

  const blockH = totalRowH + Math.max(0, rows.length - 1) * effGy
  const startX = marginMm + (innerW - blockW) / 2
  const startY = marginMm + (innerH - blockH) / 2

  const cells: SplitCell[] = []
  let y = startY
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]!
    const rowGapX = row.cols > 1 ? (blockW - row.cols * row.sizeMm) / (row.cols - 1) : 0
    const rowStartX = row.cols > 1 ? startX : startX + (blockW - row.sizeMm) / 2
    for (let col = 0; col < row.cols; col += 1) {
      cells.push({
        xMm: rowStartX + col * (row.sizeMm + rowGapX),
        yMm: y,
        widthMm: row.sizeMm,
        heightMm: row.sizeMm,
        rowIndex,
      })
    }
    y += row.sizeMm + effGy
  }
  return cells
}

export function splitTemplateCells(
  paper: PaperSize,
  template: SplitTemplate,
  gapXmm: number,
  gapYmm: number,
  autoGap = false,
): SplitCell[] {
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  const innerW = paper.widthMm - marginMm * 2
  const innerH = paper.heightMm - marginMm * 2
  if (innerW <= 0 || innerH <= 0) return []

  const gx = Math.max(0, Number.isFinite(gapXmm) ? gapXmm : 0)
  const gy = Math.max(0, Number.isFinite(gapYmm) ? gapYmm : 0)

  const fixedRows = FIXED_STICKER_ROWS[template]
  if (fixedRows) {
    return fixedStickerCells(marginMm, innerW, innerH, fixedRows, gx, gy, autoGap)
  }

  if (template === 'top1-bottom1') {
    const halfH = (innerH - gy) / 2
    if (halfH <= 0) return []
    return [
      { xMm: marginMm, yMm: marginMm, widthMm: innerW, heightMm: halfH },
      { xMm: marginMm, yMm: marginMm + halfH + gy, widthMm: innerW, heightMm: halfH },
    ]
  }

  if (template === 'grid-2x2') {
    const halfW = (innerW - gx) / 2
    const halfH = (innerH - gy) / 2
    if (halfW <= 0 || halfH <= 0) return []
    return [
      { xMm: marginMm, yMm: marginMm, widthMm: halfW, heightMm: halfH },
      { xMm: marginMm + halfW + gx, yMm: marginMm, widthMm: halfW, heightMm: halfH },
      { xMm: marginMm, yMm: marginMm + halfH + gy, widthMm: halfW, heightMm: halfH },
      { xMm: marginMm + halfW + gx, yMm: marginMm + halfH + gy, widthMm: halfW, heightMm: halfH },
    ]
  }

  if (template === 'left1-right2') {
    const halfW = (innerW - gx) / 2
    const halfH = (innerH - gy) / 2
    if (halfW <= 0 || halfH <= 0) return []
    return [
      { xMm: marginMm, yMm: marginMm, widthMm: halfW, heightMm: innerH },
      { xMm: marginMm + halfW + gx, yMm: marginMm, widthMm: halfW, heightMm: halfH },
      { xMm: marginMm + halfW + gx, yMm: marginMm + halfH + gy, widthMm: halfW, heightMm: halfH },
    ]
  }

  // Default: 'top1-bottom2' (1 big top half + 2 small bottom quarters)
  const halfW = (innerW - gx) / 2
  const halfH = (innerH - gy) / 2
  if (halfW <= 0 || halfH <= 0) return []
  return [
    { xMm: marginMm, yMm: marginMm, widthMm: innerW, heightMm: halfH },
    { xMm: marginMm, yMm: marginMm + halfH + gy, widthMm: halfW, heightMm: halfH },
    { xMm: marginMm + halfW + gx, yMm: marginMm + halfH + gy, widthMm: halfW, heightMm: halfH },
  ]
}

function overlapsReserved(candidate: Placement, reserved: Placement[], gapXmm: number, gapYmm: number): boolean {
  return reserved.some(
    (locked) =>
      candidate.xMm < locked.xMm + locked.widthMm + gapXmm &&
      candidate.xMm + candidate.widthMm + gapXmm > locked.xMm &&
      candidate.yMm < locked.yMm + locked.heightMm + gapYmm &&
      candidate.yMm + candidate.heightMm + gapYmm > locked.yMm,
  )
}

function fitItemInCell(item: LayoutItem, cell: SplitCell, autoRotate: boolean): Placement {
  const baseRot = ((Math.round(item.rotationDeg ?? 0) % 360) + 360) % 360
  const srcW = item.sourceWidthMm ?? item.widthMm
  const srcH = item.sourceHeightMm ?? item.heightMm

  const bounds0 = item.sourceWidthMm !== undefined && item.sourceHeightMm !== undefined
    ? rotatedBounds(srcW, srcH, baseRot)
    : { widthMm: item.widthMm, heightMm: item.heightMm }
  const scale0 = Math.min(cell.widthMm / bounds0.widthMm, cell.heightMm / bounds0.heightMm)
  const w0 = bounds0.widthMm * scale0
  const h0 = bounds0.heightMm * scale0
  const area0 = w0 * h0

  let widthMm = w0
  let heightMm = h0
  let chosenRot = baseRot

  if (autoRotate) {
    const rot90 = (baseRot + 90) % 360
    const bounds90 = item.sourceWidthMm !== undefined && item.sourceHeightMm !== undefined
      ? rotatedBounds(srcW, srcH, rot90)
      : { widthMm: item.heightMm, heightMm: item.widthMm }
    const scale90 = Math.min(cell.widthMm / bounds90.widthMm, cell.heightMm / bounds90.heightMm)
    const w90 = bounds90.widthMm * scale90
    const h90 = bounds90.heightMm * scale90
    const area90 = w90 * h90
    if (area90 > area0 * 1.01) {
      widthMm = w90
      heightMm = h90
      chosenRot = rot90
    }
  }

  return {
    itemId: item.id,
    xMm: cell.xMm + (cell.widthMm - widthMm) / 2,
    yMm: cell.yMm + (cell.heightMm - heightMm) / 2,
    widthMm,
    heightMm,
    ...(chosenRot !== baseRot ? { rotationDeg: chosenRot } : {}),
  }
}

export function arrangeSplitItems(
  paper: PaperSize,
  items: LayoutItem[],
  gapXmm: number,
  gapYmm: number,
  template: SplitTemplate = DEFAULT_SPLIT_TEMPLATE,
  autoRotate = true,
  reserved: Placement[] = [],
  autoGap = false,
): ArrangeResult {
  const active = items.filter((item) => item.selected && item.widthMm > 0 && item.heightMm > 0)
  if (!active.length || paper.widthMm <= 0 || paper.heightMm <= 0) {
    return { placements: [], overflow: 0 }
  }

  const cells = splitTemplateCells(paper, template, gapXmm, gapYmm, autoGap)
  if (!cells.length) return { placements: [], overflow: 0 }

  const placements: Placement[] = []
  let assignedIndex = 0
  for (const cell of cells) {
    const item =
      cell.rowIndex !== undefined
        ? active[cell.rowIndex % active.length]!
        : active[assignedIndex % active.length]!
    const placement = fitItemInCell(item, cell, autoRotate)
    if (reserved.length && overlapsReserved(placement, reserved, gapXmm, gapYmm)) {
      continue
    }
    placements.push(placement)
    assignedIndex += 1
  }

  return { placements, overflow: 0 }
}
