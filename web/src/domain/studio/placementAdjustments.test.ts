import { describe, expect, it } from 'vitest'
import { resizePlacement } from './placementAdjustments'
import * as adjustments from './placementAdjustments'
import type { Placement } from './layout'

describe('resizePlacement', () => {
  it('resizes only the selected copy around its center', () => {
    const placements: Placement[] = [
      { itemId: 'snake', xMm: 10, yMm: 10, widthMm: 40, heightMm: 20 },
      { itemId: 'snake', xMm: 60, yMm: 10, widthMm: 40, heightMm: 20 },
    ]

    const result = resizePlacement(placements, 1, 20, { widthMm: 100, heightMm: 50 })

    expect(result[0]).toEqual({ itemId: 'snake', xMm: 10, yMm: 10, widthMm: 40, heightMm: 20 })
    expect(result[1]).toEqual({ itemId: 'snake', xMm: 70, yMm: 15, widthMm: 20, heightMm: 10 })
    expect(placements[1]).toEqual({ itemId: 'snake', xMm: 60, yMm: 10, widthMm: 40, heightMm: 20 })
  })

  it('keeps enlarged copies inside the paper without changing their aspect ratio', () => {
    const placements: Placement[] = [{ itemId: 'snake', xMm: 80, yMm: 30, widthMm: 20, heightMm: 10 }]

    expect(resizePlacement(placements, 0, 200, { widthMm: 100, heightMm: 50 })).toEqual([
      { itemId: 'snake', xMm: 12, yMm: 4, widthMm: 84, heightMm: 42 },
    ])
  })

  it('rejects a non-positive width', () => {
    const placements: Placement[] = [{ itemId: 'snake', xMm: 0, yMm: 0, widthMm: 20, heightMm: 10 }]
    expect(() => resizePlacement(placements, 0, 0, { widthMm: 100, heightMm: 50 })).toThrow('有效尺寸')
  })
})

describe('resizePlacementFromCorner', () => {
  const slot = { itemId: 'one', xMm: 20, yMm: 15, widthMm: 20, heightMm: 10 }
  const paper = { widthMm: 100, heightMm: 80 }

  it.each([
    ['nw', -10, -5, 10, 10],
    ['ne', 10, -5, 20, 10],
    ['sw', -10, 5, 10, 15],
    ['se', 10, 5, 20, 15],
  ] as const)('anchors the opposite corner when dragging %s', (corner, dx, dy, xMm, yMm) => {
    expect(adjustments.resizePlacementFromCorner(slot, corner, { xMm: dx, yMm: dy }, paper))
      .toEqual({ ...slot, xMm, yMm, widthMm: 30, heightMm: 15 })
  })

  it('preserves the paper margin and stops before crossing the fixed corner', () => {
    expect(adjustments.resizePlacementFromCorner(slot, 'nw', { xMm: -80, yMm: -40 }, paper))
      .toEqual({ ...slot, xMm: 4, yMm: 7, widthMm: 36, heightMm: 18 })
    expect(adjustments.resizePlacementFromCorner(slot, 'se', { xMm: -40, yMm: -20 }, paper))
      .toEqual({ ...slot, widthMm: 1, heightMm: .5 })
  })
})

describe('box selection and equal spacing', () => {
  const slots: Placement[] = [
    { itemId: 'same', xMm: 10, yMm: 10, widthMm: 10, heightMm: 10 },
    { itemId: 'same', xMm: 35, yMm: 20, widthMm: 20, heightMm: 20 },
    { itemId: 'same', xMm: 80, yMm: 15, widthMm: 10, heightMm: 10 },
    { itemId: 'other', xMm: 10, yMm: 70, widthMm: 10, heightMm: 10 },
  ]
  const paper = { widthMm: 100, heightMm: 100 }

  it('selects instances by their centers in either drag direction and excludes locked instances', () => {
    expect(adjustments.selectPlacementsInBox(slots, { xMm: 95, yMm: 50 }, { xMm: 5, yMm: 5 }, 1)).toEqual([1, 2])
    expect(adjustments.selectPlacementsInBox(slots, { xMm: 5, yMm: 5 }, { xMm: 40, yMm: 50 })).toEqual([0])
    expect(adjustments.selectPlacementsInBox(slots, { xMm: 14, yMm: 14 }, { xMm: 46, yMm: 31 })).toEqual([0, 1])
    expect(adjustments.selectPlacementsInBox(slots, { xMm: 46, yMm: 31 }, { xMm: 14, yMm: 14 }, 1)).toEqual([1])
    expect(adjustments.selectPlacementsInBox(slots, { xMm: 10, yMm: 10 }, { xMm: 14, yMm: 14 })).toEqual([])
  })

  it('uses equal edge gaps for mixed widths on one centered row without changing other copies', () => {
    const result = adjustments.distributePlacements(slots, [2, 0, 1], 'x', paper)
    expect(result).toEqual([
      { ...slots[0], xMm: 10, yMm: 20 },
      { ...slots[1], xMm: 40, yMm: 15 },
      { ...slots[2], xMm: 80, yMm: 20 },
      slots[3],
    ])
    expect(slots[1].xMm).toBe(35)
  })

  it('uses equal edge gaps for mixed heights on one centered column', () => {
    const vertical = slots.slice(0, 3).map(slot => ({ ...slot, xMm: slot.yMm, yMm: slot.xMm, widthMm: slot.heightMm, heightMm: slot.widthMm }))
    expect(adjustments.distributePlacements(vertical, [0, 1, 2], 'y', paper)).toEqual([
      { ...vertical[0], xMm: 20, yMm: 10 },
      { ...vertical[1], xMm: 15, yMm: 40 },
      { ...vertical[2], xMm: 20, yMm: 80 },
    ])
  })

  it('rejects insufficient selections, locked selections and insufficient space without mutating input', () => {
    expect(() => adjustments.distributePlacements(slots, [0, 1], 'x', paper)).toThrow('至少')
    expect(() => adjustments.distributePlacements(slots, [0, 1, 2], 'x', paper, 1)).toThrow('锁定')
    const crowded = slots.slice(0, 3).map(slot => ({ ...slot, xMm: 10 }))
    expect(() => adjustments.distributePlacements(crowded, [0, 1, 2], 'x', paper)).toThrow('空间不足')
    expect(crowded.map(slot => slot.xMm)).toEqual([10, 10, 10])
  })

  it('rejects a result overlapping unselected items or crossing the 4mm margin', () => {
    expect(() => adjustments.distributePlacements([...slots, { ...slots[3], xMm: 40, yMm: 15 }], [0, 1, 2], 'x', paper)).toThrow('重叠')
    expect(() => adjustments.distributePlacements(slots, [0, 1, 2], 'x', { widthMm: 90, heightMm: 100 })).toThrow('4mm')
  })

  it('allows equal spacing from zero without requiring a 4mm gap to other images', () => {
    const close = [slots[0], { ...slots[0], xMm: 22 }, { ...slots[0], xMm: 34 }]
    expect(adjustments.distributePlacements(close, [0, 1, 2], 'x', paper).map(slot => slot.xMm)).toEqual([10, 22, 34])
    const touching = close.map((slot, index) => ({ ...slot, xMm: 10 + index * 10 }))
    expect(adjustments.distributePlacements(touching, [0, 1, 2], 'x', paper).map(slot => slot.xMm)).toEqual([10, 20, 30])
    expect(() => adjustments.distributePlacements([...slots, { ...slots[3], xMm: 63, yMm: 15 }], [0, 1, 2], 'x', paper)).not.toThrow()
  })
})

describe('swapPlacements', () => {
  const paper = { widthMm: 144, heightMm: 210, marginMm: 4 }

  it('swaps centers of two selected photos while keeping their exact sizes when there is no overlap', () => {
    const slots: Placement[] = [
      { itemId: 'apple', xMm: 10, yMm: 10.4, widthMm: 15, heightMm: 14.2 },
      { itemId: 'santa', xMm: 30.75, yMm: 10, widthMm: 13.5, heightMm: 15 },
      { itemId: 'wreath', xMm: 50, yMm: 10, widthMm: 15, heightMm: 15 },
    ]
    const { placements: swapped, resized } = adjustments.swapPlacements(slots, [0, 1], paper)
    expect(resized).toBe(false)
    // Center of slot 0 was (17.5, 17.5); center of slot 1 was (37.5, 17.5)
    expect(swapped[0]!.xMm + swapped[0]!.widthMm / 2).toBeCloseTo(37.5, 5)
    expect(swapped[0]!.yMm + swapped[0]!.heightMm / 2).toBeCloseTo(17.5, 5)
    expect(swapped[1]!.xMm + swapped[1]!.widthMm / 2).toBeCloseTo(17.5, 5)
    expect(swapped[1]!.yMm + swapped[1]!.heightMm / 2).toBeCloseTo(17.5, 5)
    expect(swapped[0]!.widthMm).toBe(15)
    expect(swapped[1]!.widthMm).toBe(13.5)
    expect(swapped[2]).toEqual(slots[2])
    // Does not mutate input
    expect(slots[0]!.xMm).toBe(10)
  })

  it('proportionally fits photos into each other’s frames when swapping differently-sized adjacent cells would overlap neighbors', () => {
    const mixed: Placement[] = [
      { itemId: 'big', xMm: 10, yMm: 10, widthMm: 30, heightMm: 30 },
      { itemId: 'bigNeighbor', xMm: 42, yMm: 10, widthMm: 30, heightMm: 30 },
      { itemId: 'smallA', xMm: 10, yMm: 42, widthMm: 15, heightMm: 15 },
      { itemId: 'smallB', xMm: 27, yMm: 42, widthMm: 15, heightMm: 15 },
    ]
    const { placements: swapped, resized } = adjustments.swapPlacements(mixed, [0, 2], paper)
    expect(resized).toBe(true)
    expect(swapped[0]).toEqual({ itemId: 'big', xMm: 10, yMm: 42, widthMm: 15, heightMm: 15 })
    expect(swapped[2]).toEqual({ itemId: 'smallA', xMm: 10, yMm: 10, widthMm: 30, heightMm: 30 })
  })

  it('rejects non-pair selections and locked placements', () => {
    const slots: Placement[] = [
      { itemId: 'a', xMm: 10, yMm: 10, widthMm: 15, heightMm: 15 },
      { itemId: 'b', xMm: 30, yMm: 10, widthMm: 15, heightMm: 15 },
      { itemId: 'c', xMm: 50, yMm: 10, widthMm: 15, heightMm: 15 },
    ]
    expect(() => adjustments.swapPlacements(slots, [0], paper)).toThrow('2 张')
    expect(() => adjustments.swapPlacements(slots, [0, 1, 2], paper)).toThrow('2 张')
    expect(() => adjustments.swapPlacements(slots, [0, 1], paper, 1)).toThrow('锁定')
  })
})
