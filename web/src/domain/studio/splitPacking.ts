import { rotatedBounds } from './assetGeometry'
import type { ArrangeResult, LayoutItem, PaperSize, Placement } from './layout'
import { DEFAULT_PAPER_MARGIN_MM } from './paperBounds'

export type SplitTemplate = 'top1-bottom2' | 'top1-bottom1' | 'grid-2x2' | 'left1-right2'

export interface SplitTemplateOption {
  value: SplitTemplate
  label: string
  hint: string
  slotCount: number
}

export const SPLIT_TEMPLATES: readonly SplitTemplateOption[] = [
  { value: 'top1-bottom2', label: '上 1 下 2', hint: '上1大 + 下2小', slotCount: 3 },
  { value: 'top1-bottom1', label: '上下 2 格', hint: '上下均分 2 大', slotCount: 2 },
  { value: 'grid-2x2', label: '田字 4 格', hint: '2×2 均分 4 格', slotCount: 4 },
  { value: 'left1-right2', label: '左 1 右 2', hint: '左1大 + 右2小', slotCount: 3 },
] as const

export const DEFAULT_SPLIT_TEMPLATE: SplitTemplate = 'top1-bottom2'

export interface SplitCell {
  xMm: number
  yMm: number
  widthMm: number
  heightMm: number
}

export function splitTemplateCells(
  paper: PaperSize,
  template: SplitTemplate,
  gapXmm: number,
  gapYmm: number,
): SplitCell[] {
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  const innerW = paper.widthMm - marginMm * 2
  const innerH = paper.heightMm - marginMm * 2
  if (innerW <= 0 || innerH <= 0) return []

  const gx = Math.max(0, Number.isFinite(gapXmm) ? gapXmm : 0)
  const gy = Math.max(0, Number.isFinite(gapYmm) ? gapYmm : 0)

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
): ArrangeResult {
  const active = items.filter((item) => item.selected && item.widthMm > 0 && item.heightMm > 0)
  if (!active.length || paper.widthMm <= 0 || paper.heightMm <= 0) {
    return { placements: [], overflow: 0 }
  }

  const cells = splitTemplateCells(paper, template, gapXmm, gapYmm)
  if (!cells.length) return { placements: [], overflow: 0 }

  const placements: Placement[] = []
  let assignedIndex = 0
  for (const cell of cells) {
    const item = active[assignedIndex % active.length]!
    const placement = fitItemInCell(item, cell, autoRotate)
    if (reserved.length && overlapsReserved(placement, reserved, gapXmm, gapYmm)) {
      continue
    }
    placements.push(placement)
    assignedIndex += 1
  }

  return { placements, overflow: 0 }
}
