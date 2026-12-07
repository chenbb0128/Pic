import type { PaperSize, Placement } from './layout'
import { clampPaperPosition, DEFAULT_PAPER_MARGIN_MM, outsidePaperMargin } from './paperBounds'
import { findSpacingConflict, type PlacementContour } from './patternSpacing'

interface PointMm { xMm: number; yMm: number }
export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se'

export function selectPlacementsInBox(placements: Placement[], start: PointMm, end: PointMm, lockedCount = 0): number[] {
  const left = Math.min(start.xMm, end.xMm)
  const right = Math.max(start.xMm, end.xMm)
  const top = Math.min(start.yMm, end.yMm)
  const bottom = Math.max(start.yMm, end.yMm)
  return placements.flatMap((slot, index) => {
    const centerX = slot.xMm + slot.widthMm / 2
    const centerY = slot.yMm + slot.heightMm / 2
    return index >= lockedCount && centerX >= left && centerX <= right && centerY >= top && centerY <= bottom ? [index] : []
  })
}

export function distributePlacements(placements: Placement[], indices: number[], axis: 'x' | 'y', paper: PaperSize, lockedCount = 0, contourFor?: PlacementContour): Placement[] {
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  const selected = [...new Set(indices)]
  if (selected.some(index => !Number.isInteger(index) || !placements[index])) throw new Error('选区已变化，请重新框选图片。')
  if (selected.some(index => index < lockedCount)) throw new Error('锁定组需先解锁后再进行等间距排列。')
  if (selected.length < 3) throw new Error('请至少框选 3 张图片。')
  const position = axis === 'x' ? 'xMm' : 'yMm'
  const size = axis === 'x' ? 'widthMm' : 'heightMm'
  const crossPosition = axis === 'x' ? 'yMm' : 'xMm'
  const crossSize = axis === 'x' ? 'heightMm' : 'widthMm'
  selected.sort((a, b) => placements[a]![position] - placements[b]![position] || a - b)
  const slots = selected.map(index => placements[index]!)
  const start = Math.min(...slots.map(slot => slot[position]))
  const end = Math.max(...slots.map(slot => slot[position] + slot[size]))
  const gap = (end - start - slots.reduce((sum, slot) => sum + slot[size], 0)) / (slots.length - 1)
  if (gap < -1e-6) throw new Error('当前选区空间不足，请先拉开首尾图片的位置。')
  const center = (Math.min(...slots.map(slot => slot[crossPosition])) + Math.max(...slots.map(slot => slot[crossPosition] + slot[crossSize]))) / 2
  const result = [...placements]
  let cursor = start
  for (const index of selected) {
    const slot = placements[index]!
    result[index] = { ...slot, [position]: cursor, [crossPosition]: center - slot[crossSize] / 2 }
    cursor += slot[size] + Math.max(0, gap)
  }
  const selectedSet = new Set(selected)
  for (const index of selected) {
    const slot = result[index]!
    if (outsidePaperMargin(slot, paper)) throw new Error(`排列后会超出 ${marginMm}mm 留边，请调整选区。`)
  }
  if (findSpacingConflict(result, contourFor, selectedSet)) throw new Error('排列后会与其他图案重叠，请先调整位置。')
  return result
}

export function swapPlacements(
  placements: Placement[],
  indices: number[],
  paper: PaperSize,
  lockedCount = 0,
  contourFor?: PlacementContour,
): { placements: Placement[]; resized: boolean } {
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  const selected = [...new Set(indices)]
  if (selected.length !== 2) throw new Error('请选择 2 张图片后再交换位置。')
  if (selected.some(index => !Number.isInteger(index) || !placements[index])) throw new Error('选区已变化，请重新选择图片。')
  if (selected.some(index => index < lockedCount)) throw new Error('锁定组需先解锁后再交换位置。')

  const [indexA, indexB] = selected as [number, number]
  const slotA = placements[indexA]!
  const slotB = placements[indexB]!
  const centerAx = slotA.xMm + slotA.widthMm / 2
  const centerAy = slotA.yMm + slotA.heightMm / 2
  const centerBx = slotB.xMm + slotB.widthMm / 2
  const centerBy = slotB.yMm + slotB.heightMm / 2
  const selectedSet = new Set([indexA, indexB])

  // Prefer preserving each photo's exact original size and swapping centers.
  const directA: Placement = {
    ...slotA,
    xMm: clampPaperPosition(centerBx - slotA.widthMm / 2, slotA.widthMm, paper.widthMm, marginMm),
    yMm: clampPaperPosition(centerBy - slotA.heightMm / 2, slotA.heightMm, paper.heightMm, marginMm),
  }
  const directB: Placement = {
    ...slotB,
    xMm: clampPaperPosition(centerAx - slotB.widthMm / 2, slotB.widthMm, paper.widthMm, marginMm),
    yMm: clampPaperPosition(centerAy - slotB.heightMm / 2, slotB.heightMm, paper.heightMm, marginMm),
  }
  const directResult = [...placements]
  directResult[indexA] = directA
  directResult[indexB] = directB
  if (
    !outsidePaperMargin(directA, paper) &&
    !outsidePaperMargin(directB, paper) &&
    !findSpacingConflict(directResult, contourFor, selectedSet)
  ) {
    return { placements: directResult, resized: false }
  }

  // Fallback for differently-sized cells (e.g. mixed sticker sizes or top1-bottom2): fit each into the other's frame.
  const scaleA = Math.min(slotB.widthMm / slotA.widthMm, slotB.heightMm / slotA.heightMm)
  const widthA = slotA.widthMm * scaleA
  const heightA = slotA.heightMm * scaleA
  const fittedA: Placement = {
    ...slotA,
    xMm: clampPaperPosition(centerBx - widthA / 2, widthA, paper.widthMm, marginMm),
    yMm: clampPaperPosition(centerBy - heightA / 2, heightA, paper.heightMm, marginMm),
    widthMm: widthA,
    heightMm: heightA,
  }
  const scaleB = Math.min(slotA.widthMm / slotB.widthMm, slotA.heightMm / slotB.heightMm)
  const widthB = slotB.widthMm * scaleB
  const heightB = slotB.heightMm * scaleB
  const fittedB: Placement = {
    ...slotB,
    xMm: clampPaperPosition(centerAx - widthB / 2, widthB, paper.widthMm, marginMm),
    yMm: clampPaperPosition(centerAy - heightB / 2, heightB, paper.heightMm, marginMm),
    widthMm: widthB,
    heightMm: heightB,
  }
  const fittedResult = [...placements]
  fittedResult[indexA] = fittedA
  fittedResult[indexB] = fittedB
  if (
    !outsidePaperMargin(fittedA, paper) &&
    !outsidePaperMargin(fittedB, paper) &&
    !findSpacingConflict(fittedResult, contourFor, selectedSet)
  ) {
    return { placements: fittedResult, resized: true }
  }

  throw new Error('交换后会与其他图案重叠或超出留边，请先调整周边位置。')
}

export function resizePlacement(placements: Placement[], index: number, widthMm: number, paper: PaperSize): Placement[] {
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  const selected = placements[index]
  if (!selected) throw new Error('请先选择一张图片。')
  if (!Number.isFinite(widthMm) || widthMm <= 0 || selected.widthMm <= 0 || selected.heightMm <= 0) {
    throw new Error('请输入有效尺寸。')
  }

  const width = Math.min(widthMm, paper.widthMm - marginMm * 2, selected.widthMm * (paper.heightMm - marginMm * 2) / selected.heightMm)
  if (width <= 0) throw new Error(`纸张尺寸不足以保留 ${marginMm}mm 留边。`)
  const height = selected.heightMm * width / selected.widthMm
  const centerX = selected.xMm + selected.widthMm / 2
  const centerY = selected.yMm + selected.heightMm / 2
  return placements.map((placement, placementIndex) => placementIndex === index ? {
    ...placement,
    xMm: clampPaperPosition(centerX - width / 2, width, paper.widthMm, marginMm),
    yMm: clampPaperPosition(centerY - height / 2, height, paper.heightMm, marginMm),
    widthMm: width,
    heightMm: height,
  } : placement)
}

export function resizePlacementFromCorner(slot: Placement, corner: ResizeCorner, delta: PointMm, paper: PaperSize): Placement {
  const marginMm = paper.marginMm ?? DEFAULT_PAPER_MARGIN_MM
  const west = corner.endsWith('w')
  const north = corner.startsWith('n')
  const anchorX = west ? slot.xMm + slot.widthMm : slot.xMm
  const anchorY = north ? slot.yMm + slot.heightMm : slot.yMm
  if (anchorX < marginMm - 1e-6 || anchorX > paper.widthMm - marginMm + 1e-6 ||
    anchorY < marginMm - 1e-6 || anchorY > paper.heightMm - marginMm + 1e-6) return slot
  const dx = west ? -slot.widthMm : slot.widthMm
  const dy = north ? -slot.heightMm : slot.heightMm
  const availableWidth = west ? anchorX - marginMm : paper.widthMm - marginMm - anchorX
  const availableHeight = north ? anchorY - marginMm : paper.heightMm - marginMm - anchorY
  const maxScale = Math.min(availableWidth / slot.widthMm, availableHeight / slot.heightMm)
  const desiredScale = 1 + (delta.xMm * dx + delta.yMm * dy) / (dx * dx + dy * dy)
  if (!Number.isFinite(desiredScale) || maxScale <= 0) return slot

  const minScale = Math.min(1, 1 / slot.widthMm, maxScale)
  const scale = Math.max(minScale, Math.min(maxScale, desiredScale))
  if (scale === 1) return slot
  const widthMm = slot.widthMm * scale
  const heightMm = slot.heightMm * scale
  return {
    ...slot,
    xMm: west ? anchorX - widthMm : anchorX,
    yMm: north ? anchorY - heightMm : anchorY,
    widthMm,
    heightMm,
  }
}
