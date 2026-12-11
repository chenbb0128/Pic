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

  it('splits A5 portrait into top1-bottom3 (1 top + 1 bottom-left + 2 stacked bottom-right)', () => {
    const cells = splitTemplateCells(a5Portrait, 'top1-bottom3', 4, 4)
    expect(cells).toHaveLength(4)
    expect(cells[0]).toEqual({ xMm: 4, yMm: 4, widthMm: 136, heightMm: 99 })
    expect(cells[1]).toEqual({ xMm: 4, yMm: 107, widthMm: 66, heightMm: 99 })
    expect(cells[2]).toEqual({ xMm: 74, yMm: 107, widthMm: 66, heightMm: 47.5 })
    expect(cells[3]).toEqual({ xMm: 74, yMm: 158.5, widthMm: 66, heightMm: 47.5 })

    const items = ['img1', 'img2', 'img3', 'img4'].map((id) => ({
      id,
      widthMm: 40,
      heightMm: 30,
      quantity: 1,
      selected: true,
    }))
    const arranged = arrangeSplitItems(a5Portrait, items, 4, 4, 'top1-bottom3', true)
    expect(arranged.placements.map((p) => p.itemId)).toEqual(['img1', 'img2', 'img3', 'img4'])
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

  it('lays out fixed-size sticker-large-8 (2×4 of 30×30mm) centered with gap and evenly spread with autoGap', () => {
    const cells = splitTemplateCells(a5Portrait, 'sticker-large-8', 4, 4, false)
    expect(cells).toHaveLength(8)
    for (const cell of cells) {
      expect(cell.widthMm).toBeCloseTo(30, 5)
      expect(cell.heightMm).toBeCloseTo(30, 5)
    }
    // Block is 64×132mm centered in 144×210mm => startX = 40, startY = 39
    expect(cells[0]!.xMm).toBeCloseTo(40, 5)
    expect(cells[0]!.yMm).toBeCloseTo(39, 5)
    expect(cells[1]!.xMm).toBeCloseTo(74, 5)
    expect(cells[7]!.yMm).toBeCloseTo(141, 5)

    // With autoGap=true, spreads from margin to margin (4..140, 4..206)
    const spread = splitTemplateCells(a5Portrait, 'sticker-large-8', 4, 4, true)
    expect(spread).toHaveLength(8)
    expect(spread[0]!.xMm).toBeCloseTo(4, 5)
    expect(spread[1]!.xMm + spread[1]!.widthMm).toBeCloseTo(140, 5)
    expect(spread[0]!.yMm).toBeCloseTo(4, 5)
    expect(spread[7]!.yMm + spread[7]!.heightMm).toBeCloseTo(206, 5)
  })

  it('lays out fixed-size sticker-small-18 (3×6 of 15×15mm) and sticker-mini-32 (4×8 of 10×10mm)', () => {
    const small = splitTemplateCells(a5Portrait, 'sticker-small-18', 2, 2, false)
    expect(small).toHaveLength(18)
    expect(small.every((c) => Math.abs(c.widthMm - 15) < 1e-6 && Math.abs(c.heightMm - 15) < 1e-6)).toBe(true)

    const mini = splitTemplateCells(a5Portrait, 'sticker-mini-32', 2, 2, false)
    expect(mini).toHaveLength(32)
    expect(mini.every((c) => Math.abs(c.widthMm - 10) < 1e-6 && Math.abs(c.heightMm - 10) < 1e-6)).toBe(true)
  })

  it('lays out sticker-mixed-14 (4×30mm + 6×15mm + 4×10mm) with flush left/right alignment across all rows', () => {
    const cells = splitTemplateCells(a5Portrait, 'sticker-mixed-14', 2, 2, false)
    expect(cells).toHaveLength(14)

    const sizes = cells.map((c) => c.widthMm)
    expect(sizes.slice(0, 4)).toEqual([30, 30, 30, 30])
    expect(sizes.slice(4, 10)).toEqual([15, 15, 15, 15, 15, 15])
    expect(sizes.slice(10, 14)).toEqual([10, 10, 10, 10])

    // Left edges of row 0 (30mm), row 2 (15mm), row 4 (10mm) align flush
    const leftLarge = cells[0]!.xMm
    const leftSmall = cells[4]!.xMm
    const leftMini = cells[10]!.xMm
    expect(leftSmall).toBeCloseTo(leftLarge, 5)
    expect(leftMini).toBeCloseTo(leftLarge, 5)

    // Right edges of row 0 (30mm), row 2 (15mm), row 4 (10mm) align flush
    const rightLarge = cells[1]!.xMm + cells[1]!.widthMm
    const rightSmall = cells[6]!.xMm + cells[6]!.widthMm
    const rightMini = cells[13]!.xMm + cells[13]!.widthMm
    expect(rightSmall).toBeCloseTo(rightLarge, 5)
    expect(rightMini).toBeCloseTo(rightLarge, 5)
  })

  it('returns empty cells when paper is physically too small for fixed-size stickers and clamps excessive gap', () => {
    const a7Portrait = { widthMm: 75, heightMm: 105, marginMm: 4 }
    // 4 rows × 30mm = 120mm > 97mm inner height
    expect(splitTemplateCells(a7Portrait, 'sticker-large-8', 2, 2, false)).toEqual([])

    // A6 portrait (105×144mm, margin 4 => inner 97×136mm) fits 120mm even if user gap is 10mm (clamped to 5.33mm)
    const a6Portrait = { widthMm: 105, heightMm: 144, marginMm: 4 }
    const cells = splitTemplateCells(a6Portrait, 'sticker-large-8', 4, 10, false)
    expect(cells).toHaveLength(8)
    expect(cells[0]!.yMm).toBeGreaterThanOrEqual(3.999)
    expect(cells[7]!.yMm + cells[7]!.heightMm).toBeLessThanOrEqual(140.001)
  })

  it('fits non-square images proportionally inside fixed square sticker cells without rotating', () => {
    const result = arrangeItems({
      paper: a5Portrait,
      gapXmm: 2,
      gapYmm: 2,
      mode: 'split',
      splitTemplate: 'sticker-mixed-14',
      splitAutoRotate: true,
      items: [
        {
          id: 'photo',
          widthMm: 40,
          heightMm: 20,
          sourceWidthMm: 40,
          sourceHeightMm: 20,
          rotationDeg: 0,
          quantity: 1,
          selected: true,
        },
      ],
    })
    expect(result.placements).toHaveLength(14)
    expect(result.placements.every((p) => p.rotationDeg === undefined)).toBe(true)
    // Large cell 30×30 -> 30×15; small cell 15×15 -> 15×7.5; mini cell 10×10 -> 10×5
    expect(result.placements[0]!.widthMm).toBeCloseTo(30, 5)
    expect(result.placements[0]!.heightMm).toBeCloseTo(15, 5)
    expect(result.placements[4]!.widthMm).toBeCloseTo(15, 5)
    expect(result.placements[4]!.heightMm).toBeCloseTo(7.5, 5)
    expect(result.placements[10]!.widthMm).toBeCloseTo(10, 5)
    expect(result.placements[10]!.heightMm).toBeCloseTo(5, 5)
  })

  it('fills each row with the same image across fixed-size sticker templates when multiple images are selected', () => {
    const items = ['apple', 'wreath', 'ginger', 'santa'].map((id) => ({
      id,
      widthMm: 15,
      heightMm: 15,
      quantity: 4,
      selected: true,
    }))

    // 小号 1.5×1.5cm (3×6) with 4 images (a,b,c,d): aaa / bbb / ccc / ddd / abb / ccd (counts 4,5,5,4)
    const small = arrangeSplitItems(a5Portrait, items, 4, 4, 'sticker-small-18', true)
    expect(small.placements.map((p) => p.itemId)).toEqual([
      'apple', 'apple', 'apple',
      'wreath', 'wreath', 'wreath',
      'ginger', 'ginger', 'ginger',
      'santa', 'santa', 'santa',
      'apple', 'wreath', 'wreath',
      'ginger', 'ginger', 'santa',
    ])

    // 小号 1.5×1.5cm with 3 images: 2 full rows per image (6,6,6)
    const smallThree = arrangeSplitItems(a5Portrait, items.slice(0, 3), 4, 4, 'sticker-small-18', true)
    expect(smallThree.placements.map((p) => p.itemId)).toEqual([
      'apple', 'apple', 'apple',
      'wreath', 'wreath', 'wreath',
      'ginger', 'ginger', 'ginger',
      'apple', 'apple', 'apple',
      'wreath', 'wreath', 'wreath',
      'ginger', 'ginger', 'ginger',
    ])

    // 小号 1.5×1.5cm with 5 images: 5 full rows + abc on row 6 (4,4,4,3,3)
    const fiveItems = [...items, { id: 'tree', widthMm: 15, heightMm: 15, quantity: 4, selected: true }]
    const smallFive = arrangeSplitItems(a5Portrait, fiveItems, 4, 4, 'sticker-small-18', true)
    expect(smallFive.placements.map((p) => p.itemId)).toEqual([
      'apple', 'apple', 'apple',
      'wreath', 'wreath', 'wreath',
      'ginger', 'ginger', 'ginger',
      'santa', 'santa', 'santa',
      'tree', 'tree', 'tree',
      'apple', 'wreath', 'ginger',
    ])

    // 大号 3×3cm (2×4): 4 rows, each row repeats one image across 2 columns
    const large = arrangeSplitItems(a5Portrait, items, 4, 4, 'sticker-large-8', true)
    expect(large.placements.map((p) => p.itemId)).toEqual([
      'apple', 'apple',
      'wreath', 'wreath',
      'ginger', 'ginger',
      'santa', 'santa',
    ])

    // 混合尺寸 (14贴: 2+2 / 3+3 / 4) with 4 images (a,b,c,d): AB / CD / ABB / CCD / abcd
    const mixed = arrangeSplitItems(a5Portrait, items, 2, 2, 'sticker-mixed-14', true)
    expect(mixed.placements.map((p) => p.itemId)).toEqual([
      'apple', 'wreath',
      'ginger', 'santa',
      'apple', 'wreath', 'wreath',
      'ginger', 'ginger', 'santa',
      'apple', 'wreath', 'ginger', 'santa',
    ])

    // 混合尺寸 with 2 images (a,b): AA / BB / AAA / BBB / AABB
    const mixedTwo = arrangeSplitItems(a5Portrait, items.slice(0, 2), 2, 2, 'sticker-mixed-14', true)
    expect(mixedTwo.placements.map((p) => p.itemId)).toEqual([
      'apple', 'apple',
      'wreath', 'wreath',
      'apple', 'apple', 'apple',
      'wreath', 'wreath', 'wreath',
      'apple', 'apple', 'wreath', 'wreath',
    ])

    // 混合尺寸 with 3 images (a,b,c): AB / CC / AAB / BCC / ABCC (balanced per size band)
    const mixedThree = arrangeSplitItems(a5Portrait, items.slice(0, 3), 2, 2, 'sticker-mixed-14', true)
    expect(mixedThree.placements.map((p) => p.itemId)).toEqual([
      'apple', 'wreath',
      'ginger', 'ginger',
      'apple', 'apple', 'wreath',
      'wreath', 'ginger', 'ginger',
      'apple', 'wreath', 'ginger', 'ginger',
    ])
  })
})
