import type { LayoutItem, PaperSize, Placement, SmartGrouping } from './layout'
import { DEFAULT_PAPER_MARGIN_MM } from './paperBounds'
import { customItemGap } from './patternSpacing'

// Work in inner/outer coordinates so rows and columns share the same rules.
export function arrangeGroupedItems(paper: PaperSize, ordered: LayoutItem[], gapXmm: number, gapYmm: number, reserved: Placement[], grouping: Exclude<SmartGrouping, 'free'> | 'staggeredRows'): Placement[] {
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  const columns = grouping === 'columns'
  const stagger = grouping === 'staggeredRows'
  const innerEnd = (columns ? paper.heightMm : paper.widthMm) - marginMm
  const outerEnd = (columns ? paper.widthMm : paper.heightMm) - marginMm
  let previousInnerGap = columns ? gapYmm : gapXmm
  let previousOuterGap = columns ? gapXmm : gapYmm
  const locks = reserved.map((slot) => ({
    inner: columns ? slot.yMm : slot.xMm,
    outer: columns ? slot.xMm : slot.yMm,
    innerSize: columns ? slot.heightMm : slot.widthMm,
    outerSize: columns ? slot.widthMm : slot.heightMm,
  }))
  const placements: Placement[] = []
  let bandCount = 0
  let previousBandEnd = marginMm
  let previousWidth = 0
  for (const item of ordered) {
    const innerSize = columns ? item.heightMm : item.widthMm
    const outerSize = columns ? item.widthMm : item.heightMm
    if (!Number.isFinite(innerSize) || !Number.isFinite(outerSize) || innerSize <= 0 || outerSize <= 0 ||
      innerSize > innerEnd - marginMm + 1e-7 || outerSize > outerEnd - marginMm + 1e-7) continue
    let remaining = Number.isFinite(item.quantity) ? Math.min(500, Math.floor(item.quantity)) : 0
    const innerGap = stagger ? customItemGap(item, 'x', previousInnerGap) : previousInnerGap
    const outerGap = stagger ? customItemGap(item, 'y', previousOuterGap) : previousOuterGap
    let band = bandCount ? previousBandEnd + Math.max(previousOuterGap, outerGap) : marginMm
    while (remaining > 0 && band + outerSize <= outerEnd + 1e-7) {
      const active = locks.filter((lock) => band < lock.outer + lock.outerSize + outerGap - 1e-7 &&
        band + outerSize + outerGap > lock.outer + 1e-7)
      let rowStart = marginMm
      if (stagger && bandCount % 2 === 1) {
        // Center the first copy over a gap in the preceding row, also for unequal widths.
        const pitch = previousWidth + previousInnerGap
        let offset = previousWidth + previousInnerGap / 2 - innerSize / 2
        if (offset < 0) offset += Math.ceil(-offset / pitch) * pitch
        rowStart = Math.min(marginMm + offset, innerEnd - innerSize)
      }
      let spans: [number, number][] = [[rowStart, innerEnd]]
      for (const lock of active) {
        const left = lock.inner - innerGap
        const right = lock.inner + lock.innerSize + innerGap
        spans = spans.flatMap(([start, end]) => {
          if (right <= start || left >= end) return [[start, end]] as [number, number][]
          const pieces: [number, number][] = []
          if (left > start) pieces.push([start, left])
          if (right < end) pieces.push([right, end])
          return pieces
        })
      }
      const before = remaining
      for (const [spanStart, end] of spans) {
        const pitch = innerSize + innerGap
        const start = stagger ? rowStart + Math.max(0, Math.ceil((spanStart - rowStart - 1e-7) / pitch)) * pitch : spanStart
        if (start + innerSize > end + 1e-7) continue
        const count = Math.min(remaining, Math.floor((end - start + innerGap + 1e-7) / pitch))
        for (let index = 0; index < count; index += 1) {
          const inner = start + index * pitch
          placements.push({ itemId: item.id, xMm: columns ? band : inner, yMm: columns ? inner : band, widthMm: item.widthMm, heightMm: item.heightMm })
        }
        remaining -= count
      }
      if (remaining < before) {
        // Never let another material fill this band's partial last row/column.
        bandCount += 1
        previousWidth = innerSize
        previousInnerGap = innerGap
        previousOuterGap = outerGap
        previousBandEnd = band + outerSize
        band = previousBandEnd + outerGap
      } else {
        const exits = active.map((lock) => lock.outer + lock.outerSize + outerGap).filter((edge) => edge > band + 1e-7)
        if (!exits.length) break
        band = Math.min(...exits)
      }
    }
  }
  return placements
}
