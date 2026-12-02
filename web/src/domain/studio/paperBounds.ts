import type { PaperSize, Placement } from './layout'

export const DEFAULT_PAPER_MARGIN_MM = 4

export function clampPaperPosition(positionMm: number, sizeMm: number, paperEdgeMm: number, marginMm = DEFAULT_PAPER_MARGIN_MM): number {
  return Math.max(marginMm, Math.min(paperEdgeMm - marginMm - sizeMm, positionMm))
}

export function outsidePaperMargin(slot: Placement, paper: PaperSize): boolean {
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  return slot.xMm < marginMm - 1e-6 || slot.yMm < marginMm - 1e-6 ||
    slot.xMm + slot.widthMm > paper.widthMm - marginMm + 1e-6 ||
    slot.yMm + slot.heightMm > paper.heightMm - marginMm + 1e-6
}
