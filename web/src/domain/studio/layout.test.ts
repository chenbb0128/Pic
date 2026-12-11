import { describe, expect, it } from 'vitest'
import { arrangeItems, horizontalPaperSize, orientedPaperSize, paperSize } from './layout'

describe('paperSize', () => {
  it('uses the requested printable dimensions and rotates them for portrait', () => {
    expect(paperSize('A3', 'landscape')).toEqual({ widthMm: 420, heightMm: 293 })
    expect(paperSize('A3', 'portrait')).toEqual({ widthMm: 293, heightMm: 420 })
    expect(paperSize('A4', 'landscape')).toEqual({ widthMm: 293, heightMm: 210 })
    expect(paperSize('A4', 'portrait')).toEqual({ widthMm: 210, heightMm: 293 })
    expect(paperSize('A5', 'landscape')).toEqual({ widthMm: 210, heightMm: 144 })
    expect(paperSize('A5', 'portrait')).toEqual({ widthMm: 144, heightMm: 210 })
    expect(paperSize('A6', 'landscape')).toEqual({ widthMm: 144, heightMm: 105 })
    expect(paperSize('A6', 'portrait')).toEqual({ widthMm: 105, heightMm: 144 })
    expect(paperSize('A7', 'landscape')).toEqual({ widthMm: 105, heightMm: 75 })
    expect(paperSize('A7', 'portrait')).toEqual({ widthMm: 75, heightMm: 105 })
  })
})

describe('horizontalPaperSize', () => {
  it('keeps both preset and reversed custom paper horizontal', () => {
    expect(horizontalPaperSize('A4', 100, 200)).toEqual({ widthMm: 293, heightMm: 210 })
    expect(horizontalPaperSize('custom', 100, 200)).toEqual({ widthMm: 200, heightMm: 100 })
  })
})

describe('orientedPaperSize', () => {
  it('rotates preset and custom sheets into portrait dimensions', () => {
    expect(orientedPaperSize('A4', 'portrait', 297, 210)).toEqual({ widthMm: 210, heightMm: 293 })
    expect(orientedPaperSize('custom', 'portrait', 297, 210)).toEqual({ widthMm: 210, heightMm: 297 })
    expect(orientedPaperSize('custom', 'portrait', 100, 200)).toEqual({ widthMm: 100, heightMm: 200 })
    expect(orientedPaperSize('custom', 'landscape', 100, 200)).toEqual({ widthMm: 200, heightMm: 100 })
  })
})

describe('arrangeItems', () => {
  it.each([false, true])('stacks balanced copies while keeping equal counts (autoGap=%s)', (autoGap) => {
    const result = arrangeItems({
      paper: { widthMm: 130, heightMm: 60 }, mode: 'balanced', gapMm: 5, autoGap,
      items: [
        { id: 'small', widthMm: 10, heightMm: 10, quantity: 1, selected: true },
        { id: 'large', widthMm: 50, heightMm: 50, quantity: 1, selected: true },
      ],
    })
    const small = result.placements.filter(p => p.itemId === 'small')
    expect(small).toHaveLength(2)
    expect(result.placements.filter(p => p.itemId === 'large')).toHaveLength(2)
    expect(small[0].xMm).toBe(small[1].xMm)
    expect(small[1].yMm - small[0].yMm).toBe(15)
    expect(result.overflow).toBe(0)
  })

  it.each([false, true])('fills compact side columns before starting another band (autoGap=%s)', (autoGap) => {
    for (const heightMm of [58, 118]) {
      const options = {
        paper: { widthMm: 108, heightMm }, mode: 'compact' as const, gapMm: 4, autoGap,
        items: [
          { id: 'small', widthMm: 10, heightMm: 10, quantity: 1, selected: true },
          { id: 'large', widthMm: 50, heightMm: 50, quantity: 1, selected: true },
        ],
      }
      const result = arrangeItems(options)
      const bands = heightMm === 58 ? 1 : 2
      expect(result.placements.filter(p => p.itemId === 'large')).toHaveLength(bands)
      expect(result.placements.filter(p => p.itemId === 'small')).toHaveLength(bands * 9)
      expect(result.placements[0].itemId).toBe('large')
      // Independent spacing and forced rows belong to custom mode only.
      expect(arrangeItems({ ...options, items: options.items.map(item => ({ ...item, gapXmm: 80, gapYmm: 80, startNewRow: true })) })).toEqual(result)
      const gap = autoGap ? 5 : 4
      for (const [i, p] of result.placements.entries()) {
        const original = options.items.find(item => item.id === p.itemId)!
        expect([p.widthMm, p.heightMm]).toEqual([original.widthMm, original.heightMm])
        expect(p.xMm).toBeGreaterThanOrEqual(4 - 0.001)
        expect(p.yMm).toBeGreaterThanOrEqual(4 - 0.001)
        expect(p.xMm + p.widthMm).toBeLessThanOrEqual(104 + 0.001)
        expect(p.yMm + p.heightMm).toBeLessThanOrEqual(heightMm - 4 + 0.001)
        for (const q of result.placements.slice(i + 1)) {
          expect(p.xMm + p.widthMm + gap <= q.xMm + 0.001 || q.xMm + q.widthMm + gap <= p.xMm + 0.001 ||
            p.yMm + p.heightMm + gap <= q.yMm + 0.001 || q.yMm + q.heightMm + gap <= p.yMm + 0.001).toBe(true)
        }
      }
    }
  })

  it.each([false, true])('uses independent custom gaps instead of automatic spreading (autoGap=%s)', (autoGap) => {
    const result = arrangeItems({
      paper: { widthMm: 48, heightMm: 48 }, mode: 'custom', gapXmm: 20, gapYmm: 20, autoGap,
      items: [{ id: 'A', widthMm: 10, heightMm: 10, quantity: 6, selected: true, gapXmm: 7, gapYmm: 3 }],
    })
    expect(result.overflow).toBe(0)
    expect(result.placements.map(p => [p.xMm, p.yMm])).toEqual([
      [10.5, 4], [27.5, 4], [10.5, 17], [27.5, 17], [10.5, 30], [27.5, 30],
    ])
  })

  it('uses the larger adjacent custom gap and treats zero as an override', () => {
    const result = arrangeItems({
      paper: { widthMm: 108, heightMm: 18 }, mode: 'custom', gapMm: 20,
      items: [
        { id: 'A', widthMm: 10, heightMm: 10, quantity: 1, selected: true, gapXmm: 12 },
        { id: 'B', widthMm: 10, heightMm: 10, quantity: 1, selected: true, gapXmm: 2 },
        { id: 'C', widthMm: 10, heightMm: 10, quantity: 2, selected: true, gapXmm: 0 },
      ],
    })
    expect(result.overflow).toBe(0)
    const [a, b, c, d] = result.placements
    expect(b.xMm - a.xMm - 10).toBe(12)
    expect(c.xMm - b.xMm - 10).toBe(2)
    expect(d.xMm - c.xMm - 10).toBe(0)
  })

  it('uses a small pattern\'s own vertical gap when stacking beside a tall pattern', () => {
    const result = arrangeItems({
      paper: { widthMm: 108, heightMm: 58 }, mode: 'custom', gapMm: 0,
      items: [
        { id: 'A', widthMm: 40, heightMm: 40, quantity: 1, selected: true },
        { id: 'B', widthMm: 10, heightMm: 10, quantity: 3, selected: true, gapXmm: 3, gapYmm: 4 },
      ],
    })
    const small = result.placements.filter(p => p.itemId === 'B')
    expect(result.overflow).toBe(0)
    expect(small.map(p => p.yMm)).toEqual([4, 18, 32])
    expect(new Set(small.map(p => p.xMm)).size).toBe(1)
    expect(small[0].xMm - result.placements[0].xMm - 40).toBe(3)
  })

  it.each(['x', 'y'] as const)('keeps automatic spacing on the axis without an independent %s override', (axis) => {
    const result = arrangeItems({
      paper: { widthMm: 58, heightMm: 58 }, mode: 'custom', autoGap: true,
      items: [{ id: 'A', widthMm: 10, heightMm: 10, quantity: 4, selected: true,
        ...(axis === 'x' ? { gapXmm: 25 } : { gapYmm: 25 }) }],
    })
    expect(result.placements.map(p => [p.xMm, p.yMm])).toEqual(axis === 'x'
      ? [[6.5, 4], [41.5, 4], [6.5, 44], [41.5, 44]]
      : [[4, 4], [24, 4], [44, 4], [24, 39]])
  })

  it('staggers wrapped copies on alternate rows and keeps fixed gaps', () => {
    const result = arrangeItems({
      paper: { widthMm: 70, heightMm: 36, marginMm: 0 }, mode: 'custom', staggerRows: true,
      gapXmm: 4, gapYmm: 3,
      items: [{ id: 'A', widthMm: 20, heightMm: 10, quantity: 9, selected: true }],
    })
    expect(result.placements.map(p => [p.xMm, p.yMm])).toEqual([
      [0, 0], [24, 0], [48, 0], [12, 13], [36, 13], [0, 26], [24, 26], [48, 26],
    ])
    expect(result.overflow).toBe(1)
  })

  it('staggers different materials over the previous gaps and inherits their spacing', () => {
    const result = arrangeItems({
      paper: { widthMm: 100, heightMm: 60, marginMm: 4 }, mode: 'custom', staggerRows: true,
      autoGap: true,
      items: [
        { id: 'A', widthMm: 20, heightMm: 10, gapXmm: 6, gapYmm: 0, quantity: 2, selected: true },
        { id: 'B', widthMm: 12, heightMm: 8, quantity: 3, selected: true },
        { id: 'C', widthMm: 16, heightMm: 9, gapXmm: 0, gapYmm: 3, quantity: 2, selected: true },
      ],
    })
    expect(result.placements.map(p => [p.itemId, p.xMm, p.yMm])).toEqual([
      ['A', 4, 4], ['A', 30, 4], ['B', 21, 14], ['B', 39, 14], ['B', 57, 14],
      ['C', 4, 25], ['C', 20, 25],
    ])
    expect(result.overflow).toBe(0)
  })

  it('keeps a full-width staggered copy inside both margins', () => {
    const result = arrangeItems({
      paper: { widthMm: 44, heightMm: 30, marginMm: 2 }, mode: 'custom', staggerRows: true,
      gapMm: 0, items: [{ id: 'wide', widthMm: 40, heightMm: 10, quantity: 2, selected: true }],
    })
    expect(result.placements.map(p => [p.xMm, p.yMm])).toEqual([[2, 2], [2, 12]])
    expect(result.overflow).toBe(0)
  })

  it('starts a custom material on a new row once, keeping its copies together', () => {
    const result = arrangeItems({
      paper: { widthMm: 108, heightMm: 68 }, mode: 'custom', gapXmm: 2, gapYmm: 3,
      items: [
        { id: 'A', widthMm: 40, heightMm: 40, quantity: 1, selected: true },
        { id: 'B', widthMm: 10, heightMm: 10, quantity: 3, selected: true, startNewRow: true, gapYmm: 7 },
        { id: 'C', widthMm: 10, heightMm: 10, quantity: 1, selected: true },
      ],
    })
    expect(result.overflow).toBe(0)
    expect(result.placements.map(p => p.yMm)).toEqual([4, 51, 51, 51, 51])
  })

  it('does not backfill above a forced row when the first material in it cannot fit', () => {
    const result = arrangeItems({
      paper: { widthMm: 108, heightMm: 68 }, mode: 'custom', gapMm: 4,
      items: [
        { id: 'A', widthMm: 60, heightMm: 40, quantity: 1, selected: true },
        { id: 'B', widthMm: 40, heightMm: 30, quantity: 1, selected: true, startNewRow: true },
        { id: 'C', widthMm: 10, heightMm: 10, quantity: 2, selected: true },
      ],
    })
    expect(result.placements.map(p => [p.itemId, p.yMm])).toEqual([['A', 4], ['C', 48], ['C', 48]])
    expect(result.overflow).toBe(1)
  })

  it('keeps vertical gaps when a later material increases the current row gap', () => {
    const result = arrangeItems({
      paper: { widthMm: 108, heightMm: 88 }, mode: 'custom', gapMm: 0,
      items: [
        { id: 'A', widthMm: 100, heightMm: 20, quantity: 1, selected: true },
        { id: 'B', widthMm: 30, heightMm: 20, quantity: 1, selected: true },
        { id: 'C', widthMm: 10, heightMm: 10, quantity: 2, selected: true, gapYmm: 12 },
      ],
    })
    expect(result.overflow).toBe(0)
    expect(result.placements.map(p => p.yMm)).toEqual([4, 36, 36, 36])
  })

  it('ignores per-material custom rules in smart mode', () => {
    const options = {
      paper: { widthMm: 108, heightMm: 68 }, mode: 'smart' as const, gapMm: 2,
      items: [
        { id: 'A', widthMm: 40, heightMm: 40, quantity: 1, selected: true, priority: 2 },
        { id: 'B', widthMm: 10, heightMm: 10, quantity: 3, selected: true, priority: 1 },
      ],
    }
    expect(arrangeItems({ ...options, items: options.items.map(item => ({ ...item, gapXmm: 30, gapYmm: 30, startNewRow: true })) }))
      .toEqual(arrangeItems(options))
  })

  it.each([false, true])('stacks small patterns beside a tall one without overlap (autoGap=%s)', (autoGap) => {
    const result = arrangeItems({
      paper: { widthMm: 108, heightMm: 58 }, mode: 'custom', gapXmm: 4, gapYmm: 4, autoGap,
      items: [
        { id: 'B', widthMm: 10, heightMm: 10, quantity: 9, selected: true },
        { id: 'A', widthMm: 50, heightMm: 50, quantity: 1, selected: true, important: true },
      ],
    })
    expect(result.placements).toHaveLength(10)
    expect(result.overflow).toBe(0)
    expect(result.placements[0].itemId).toBe('A')
    const small = result.placements.filter(p => p.itemId === 'B')
    expect(new Set(small.map(p => p.xMm)).size).toBe(3)
    expect(small.slice(0, 3).every(p => p.xMm === small[0].xMm)).toBe(true)
    expect(small[0].yMm).toBe(4)
    expect(small[1].yMm).toBe(autoGap ? 19 : 18)
    expect(small[2].yMm).toBe(autoGap ? 34 : 32)
    const gap = autoGap ? 5 : 4
    for (const [i, p] of result.placements.entries()) {
      expect(p.xMm).toBeGreaterThanOrEqual(4)
      expect(p.yMm).toBeGreaterThanOrEqual(4)
      expect(p.xMm + p.widthMm).toBeLessThanOrEqual(104)
      expect(p.yMm + p.heightMm).toBeLessThanOrEqual(54)
      for (const q of result.placements.slice(i + 1)) {
        expect(p.xMm + p.widthMm + gap <= q.xMm + 0.001 || q.xMm + q.widthMm + gap <= p.xMm + 0.001 ||
          p.yMm + p.heightMm + gap <= q.yMm + 0.001 || q.yMm + q.heightMm + gap <= p.yMm + 0.001).toBe(true)
      }
    }
  })

  it('fills the last tall row with small columns before starting another row', () => {
    const result = arrangeItems({
      paper: { widthMm: 210, heightMm: 112 }, mode: 'custom', gapXmm: 4, gapYmm: 4,
      items: [
        { id: 'A', widthMm: 50, heightMm: 50, quantity: 5, selected: true },
        { id: 'B', widthMm: 10, heightMm: 10, quantity: 20, selected: true },
      ],
    })
    expect(result.overflow).toBe(0)
    expect(result.placements).toHaveLength(25)
    expect(Math.max(...result.placements.map(p => p.yMm + p.heightMm))).toBe(108)
    expect(result.placements.filter(p => p.itemId === 'B').every(p => p.yMm >= 58 && p.yMm < 108)).toBe(true)
  })

  it('keeps the remaining row space available when an intermediate pattern does not fit', () => {
    const result = arrangeItems({
      paper: { widthMm: 108, heightMm: 68 }, mode: 'custom', gapMm: 4,
      items: [
        { id: 'A', widthMm: 60, heightMm: 60, quantity: 1, selected: true },
        { id: 'B', widthMm: 40, heightMm: 60, quantity: 1, selected: true },
        { id: 'C', widthMm: 10, heightMm: 10, quantity: 6, selected: true },
      ],
    })
    expect(result.placements.filter(p => p.itemId === 'C')).toHaveLength(6)
    expect(result.placements.filter(p => p.itemId === 'B')).toHaveLength(0)
    expect(result.overflow).toBe(1)
  })

  it('places priority images first in custom mode, keeping upload order within each priority', () => {
    const result = arrangeItems({
      paper: { widthMm: 108, heightMm: 58 }, gapMm: 0, mode: 'custom',
      items: [
        { id: 'normal', widthMm: 50, heightMm: 50, quantity: 2, selected: true },
        { id: 'priority-first', widthMm: 50, heightMm: 50, quantity: 1, selected: true, important: true },
        { id: 'priority-second', widthMm: 50, heightMm: 50, quantity: 1, selected: true, important: true },
      ],
    })
    expect(result.placements.map((slot) => slot.itemId)).toEqual(['priority-first', 'priority-second'])
    expect(result.overflow).toBe(2)
  })

  it('honors custom quantities without placing anything outside the sheet', () => {
    const result = arrangeItems({
      paper: { widthMm: 58, heightMm: 33 },
      gapMm: 5,
      mode: 'custom',
      items: [{ id: 'flower', widthMm: 20, heightMm: 20, quantity: 3, selected: true }],
    })

    expect(result.placements.map(({ xMm, yMm }) => [xMm, yMm])).toEqual([[6.5, 4], [31.5, 4]])
    expect(result.overflow).toBe(1)
  })

  it('balances two image counts while continuing into the same row', () => {
    const result = arrangeItems({
      paper: { widthMm: 297, heightMm: 210 },
      gapXmm: 5,
      gapYmm: 5,
      mode: 'balanced',
      items: [
        { id: 'head', widthMm: 50, heightMm: 50, quantity: 1, selected: true },
        { id: 'dog', widthMm: 38, heightMm: 50, quantity: 1, selected: true },
      ],
    })

    const rows = new Map<number, string[]>()
    for (const placement of result.placements) {
      rows.set(placement.yMm, [...(rows.get(placement.yMm) ?? []), placement.itemId])
    }
    expect([...rows]).toEqual([
      [5, ['dog', 'dog', 'dog', 'dog', 'dog', 'dog']],
      [60, ['dog', 'dog', 'head', 'head', 'head']],
      [115, ['head', 'head', 'head', 'head', 'head']],
    ])
    expect(result.placements).toHaveLength(16)
    expect(result.placements[0].xMm).toBe(5)
    expect(result.placements[1].xMm).toBeCloseTo(54.8)
    expect(result.placements[5].xMm + result.placements[5].widthMm).toBe(292)
    expect(result.placements[6].xMm).toBe(5)
    expect(result.placements[10].xMm + result.placements[10].widthMm).toBe(292)
    expect(result.overflow).toBe(0)
  })

  it('uses different horizontal and vertical gaps', () => {
    const result = arrangeItems({
      paper: { widthMm: 33, heightMm: 33 },
      gapXmm: 5,
      gapYmm: 2,
      mode: 'custom',
      items: [{ id: 'a', widthMm: 10, heightMm: 10, quantity: 3, selected: true }],
    })
    expect(result.placements.map(({ xMm, yMm }) => [xMm, yMm])).toEqual([[4, 4], [19, 4], [11.5, 16]])
  })

  it('centers each row on the A4 sheet without changing sticker gaps', () => {
    const result = arrangeItems({
      paper: { widthMm: 297, heightMm: 210 },
      gapXmm: 5,
      gapYmm: 2,
      mode: 'custom',
      items: [{ id: 'a', widthMm: 50, heightMm: 50, quantity: 12, selected: true }],
    })
    expect(result.placements.slice(0, 5).map(({ xMm, yMm }) => [xMm, yMm])).toEqual([
      [13.5, 4], [68.5, 4], [123.5, 4], [178.5, 4], [233.5, 4],
    ])
    expect(result.placements.slice(-2).map(({ xMm, yMm }) => [xMm, yMm])).toEqual([[96, 108], [151, 108]])
  })

  it('automatically spreads a row across the sheet', () => {
    const result = arrangeItems({
      paper: { widthMm: 100, heightMm: 50 },
      gapXmm: 2,
      gapYmm: 2,
      autoGap: true,
      mode: 'custom',
      items: [{ id: 'a', widthMm: 10, heightMm: 10, quantity: 2, selected: true }],
    })
    expect(result.placements.map(({ xMm, yMm }) => [xMm, yMm])).toEqual([[4, 20], [86, 20]])
  })

  it.each(['balanced', 'compact', 'custom', 'smart'] as const)('keeps a 4mm margin on every edge in %s mode', (mode) => {
    for (const autoGap of [false, true]) {
      const result = arrangeItems({
        paper: { widthMm: 40, heightMm: 30 }, gapMm: 0, autoGap, mode,
        items: [{ id: 'exact-fit', widthMm: 32, heightMm: 22, quantity: 2, selected: true }],
      })
      expect(result.placements).toEqual([{ itemId: 'exact-fit', xMm: 4, yMm: 4, widthMm: 32, heightMm: 22 }])
    }
  })

  it.each(['balanced', 'compact', 'custom', 'smart'] as const)('does not shrink oversized patterns to bypass the margin in %s mode', (mode) => {
    const result = arrangeItems({
      paper: { widthMm: 40, heightMm: 30 }, mode,
      items: [{ id: 'too-wide', widthMm: 33, heightMm: 22, quantity: 2, selected: true }],
    })
    expect(result.placements).toEqual([])
    expect(result.overflow).toBe(mode === 'custom' || mode === 'smart' ? 2 : 0)
  })
})
