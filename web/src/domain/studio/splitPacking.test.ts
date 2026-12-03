import { describe, expect, it } from 'vitest'
import { arrangeItems } from './layout'
import { arrangeSplitItems, splitTemplateCells } from './splitPacking'

describe('split-grid packing (分格拼版)', () => {
  const a5Portrait = { widthMm: 144, heightMm: 210, marginMm: 4 }

  it('splits A5 portrait into 1 large top half and 2 smaller bottom quarters with margin and gap', () => {
    const cells = splitTemplateCells(a5Portrait, 'top1-bottom2', 4, 4)
    expect(cells).toHaveLength(3)
    // Inner width = 136, inner height = 202; topH = botH = 99; botW = 66
    expect(cells[0]).toEqual({ xMm: 4, yMm: 4, widthMm: 136, heightMm: 99 })
    expect(cells[1]).toEqual({ xMm: 4, yMm: 107, widthMm: 66, heightMm: 99 })
    expect(cells[2]).toEqual({ xMm: 74, yMm: 107, widthMm: 66, heightMm: 99 })
  })

  it('auto-rotates a single portrait image by 90° in the top wide cell and keeps 0° in bottom tall cells', () => {
    const result = arrangeItems({
      paper: a5Portrait,
      gapXmm: 4,
      gapYmm: 4,
      mode: 'split',
      splitTemplate: 'top1-bottom2',
      splitAutoRotate: true,
      items: [
        {
          id: 'baby',
          widthMm: 34.3,
          heightMm: 50,
          sourceWidthMm: 34.3,
          sourceHeightMm: 50,
          rotationDeg: 0,
          quantity: 1,
          selected: true,
        },
      ],
    })

    expect(result.overflow).toBe(0)
    expect(result.placements).toHaveLength(3)
    // Top placement rotated 90° to fill landscape 136×99 cell larger
    expect(result.placements[0]!.rotationDeg).toBe(90)
    expect(result.placements[0]!.widthMm).toBeCloseTo(136, 1)
    expect(result.placements[0]!.heightMm).toBeLessThanOrEqual(99.01)
    // Bottom two placements remain 0° (no rotation override) and fill portrait 66×99 cells
    expect(result.placements[1]!.rotationDeg).toBeUndefined()
    expect(result.placements[2]!.rotationDeg).toBeUndefined()
    expect(result.placements[1]!.widthMm).toBeCloseTo(66, 1)
    expect(result.placements[2]!.xMm).toBeGreaterThan(73.9)
  })

  it('preserves original orientation when splitAutoRotate is disabled', () => {
    const result = arrangeSplitItems(
      a5Portrait,
      [
        {
          id: 'baby',
          widthMm: 34.3,
          heightMm: 50,
          sourceWidthMm: 34.3,
          sourceHeightMm: 50,
          rotationDeg: 0,
          quantity: 1,
          selected: true,
        },
      ],
      4,
      4,
      'top1-bottom2',
      false,
    )
    expect(result.placements).toHaveLength(3)
    expect(result.placements.every((slot) => slot.rotationDeg === undefined)).toBe(true)
    // Top cell still centers the unrotated portrait image (height = 99mm, width = 99 * 34.3/50 ≈ 67.91mm)
    expect(result.placements[0]!.heightMm).toBeCloseTo(99, 1)
    expect(result.placements[0]!.widthMm).toBeCloseTo((99 * 34.3) / 50, 1)
  })

  it('assigns multiple selected images in list order across top1-bottom2 and grid-2x2', () => {
    const items = ['img1', 'img2', 'img3'].map((id) => ({
      id,
      widthMm: 40,
      heightMm: 40,
      quantity: 1,
      selected: true,
    }))
    const three = arrangeSplitItems(a5Portrait, items, 4, 4, 'top1-bottom2', true)
    expect(three.placements.map((p) => p.itemId)).toEqual(['img1', 'img2', 'img3'])

    const four = arrangeSplitItems(a5Portrait, items, 4, 4, 'grid-2x2', true)
    expect(four.placements.map((p) => p.itemId)).toEqual(['img1', 'img2', 'img3', 'img1'])

    const two = arrangeSplitItems(a5Portrait, items, 4, 4, 'top1-bottom1', true)
    expect(two.placements.map((p) => p.itemId)).toEqual(['img1', 'img2'])

    const leftRight = arrangeSplitItems({ widthMm: 210, heightMm: 144, marginMm: 4 }, items, 4, 4, 'left1-right2', true)
    expect(leftRight.placements.map((p) => p.itemId)).toEqual(['img1', 'img2', 'img3'])
  })
})
