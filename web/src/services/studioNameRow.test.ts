import { describe, expect, it, vi } from 'vitest'
import { arrangeItems, type LayoutItem, type LayoutMode } from '../domain/studio/layout'
import { outsidePaperMargin } from '../domain/studio/paperBounds'
import {
  computeNameRowSlots,
  DEFAULT_NAME_ROW_CONFIG,
  drawStudioNameRow,
  isNameRowActive,
  paperForNameRowLayout,
  shiftPlacementsForNameRow,
  type StudioNameRowConfig,
} from './studioNameRow'

const a5Portrait = { widthMm: 144, heightMm: 210, marginMm: 4 }
const sampleItems: LayoutItem[] = ['a', 'b', 'c', 'd'].map((id) => ({
  id,
  widthMm: 25,
  heightMm: 25,
  sourceWidthMm: 25,
  sourceHeightMm: 25,
  quantity: 4,
  selected: true,
}))

function activeConfig(patch: Partial<StudioNameRowConfig> = {}): StudioNameRowConfig {
  return {
    ...DEFAULT_NAME_ROW_CONFIG,
    enabled: true,
    text: '杭杭',
    ...patch,
  }
}

describe('studioNameRow (所有排版通用名字贴)', () => {
  it('reserves non-overlapping top/bottom bands across all 6 layout modes', () => {
    const modes: LayoutMode[] = ['balanced', 'compact', 'custom', 'smart', 'neat', 'split']
    for (const position of ['top', 'bottom'] as const) {
      const config = activeConfig({ position, heightMm: 8 })
      for (const mode of modes) {
        const gapY = 4
        const layoutPaper = paperForNameRowLayout(a5Portrait, config, gapY)
        const result = arrangeItems({
          paper: layoutPaper,
          gapXmm: 4,
          gapYmm: gapY,
          mode,
          splitTemplate: 'top1-bottom2',
          items: sampleItems,
        })
        const placements = shiftPlacementsForNameRow(result.placements, a5Portrait, config, gapY, 1)
        expect(placements.length).toBeGreaterThan(0)

        const nameSlots = computeNameRowSlots(a5Portrait, placements, config, gapY)
        expect(nameSlots.length).toBeGreaterThan(0)

        for (const p of placements) {
          expect(outsidePaperMargin(p, a5Portrait)).toBe(false)
          for (const ns of nameSlots) {
            if (position === 'top') {
              // Name row sits strictly above every placement with >= 2mm clearance.
              expect(ns.yMm).toBeGreaterThanOrEqual(a5Portrait.marginMm - 1e-6)
              expect(ns.yMm + ns.heightMm).toBeLessThanOrEqual(p.yMm - 1.99)
            } else {
              // Name row sits strictly below every placement and within bottom margin.
              expect(ns.yMm).toBeGreaterThanOrEqual(p.yMm + p.heightMm + 1.99)
              expect(ns.yMm + ns.heightMm).toBeLessThanOrEqual(a5Portrait.heightMm - a5Portrait.marginMm + 1e-6)
            }
          }
        }
      }
    }
  })

  it('aligns name row automatically with columns on mini 4×8, small 3×6, and mixed-14 sheets', () => {
    const gapY = 4
    const topConfig = activeConfig({ position: 'top', autoCount: true, heightMm: 8 })

    // 1×1cm 4×8 (matching user photo: 4 names aligned right above 4 columns)
    const miniPaper = paperForNameRowLayout(a5Portrait, topConfig, gapY)
    const miniPlaced = shiftPlacementsForNameRow(
      arrangeItems({ paper: miniPaper, gapXmm: 4, gapYmm: gapY, mode: 'split', splitTemplate: 'sticker-mini-32', items: sampleItems }).placements,
      a5Portrait,
      topConfig,
      gapY,
      1,
    )
    const miniNames = computeNameRowSlots(a5Portrait, miniPlaced, topConfig, gapY)
    expect(miniNames).toHaveLength(4)
    for (let col = 0; col < 4; col += 1) {
      const colCenter = miniPlaced[col]!.xMm + miniPlaced[col]!.widthMm / 2
      expect(miniNames[col]!.centerXmm).toBeCloseTo(colCenter, 4)
    }

    // 1.5×1.5cm 3×6 -> 3 names aligned above 3 columns
    const smallPlaced = shiftPlacementsForNameRow(
      arrangeItems({ paper: miniPaper, gapXmm: 4, gapYmm: gapY, mode: 'split', splitTemplate: 'sticker-small-18', items: sampleItems }).placements,
      a5Portrait,
      topConfig,
      gapY,
      1,
    )
    expect(computeNameRowSlots(a5Portrait, smallPlaced, topConfig, gapY)).toHaveLength(3)

    // 混合尺寸 (2+2 / 3+3 / 4): top aligns to 2 big cols, bottom aligns to 4 mini cols, manual count overrides to 4 at top
    const mixedTopPlaced = shiftPlacementsForNameRow(
      arrangeItems({ paper: miniPaper, gapXmm: 4, gapYmm: gapY, mode: 'split', splitTemplate: 'sticker-mixed-14', items: sampleItems }).placements,
      a5Portrait,
      topConfig,
      gapY,
      1,
    )
    expect(computeNameRowSlots(a5Portrait, mixedTopPlaced, topConfig, gapY)).toHaveLength(2)

    const manualFour = activeConfig({ position: 'top', autoCount: false, count: 4, heightMm: 8 })
    expect(computeNameRowSlots(a5Portrait, mixedTopPlaced, manualFour, gapY)).toHaveLength(4)

    const bottomConfig = activeConfig({ position: 'bottom', autoCount: true, heightMm: 8 })
    const mixedBotPlaced = arrangeItems({
      paper: paperForNameRowLayout(a5Portrait, bottomConfig, gapY),
      gapXmm: 4,
      gapYmm: gapY,
      mode: 'split',
      splitTemplate: 'sticker-mixed-14',
      items: sampleItems,
    }).placements
    expect(computeNameRowSlots(a5Portrait, mixedBotPlaced, bottomConfig, gapY)).toHaveLength(4)
  })

  it('draws stroked and filled names on canvas and shrinks overly wide text to fit', () => {
    const strokeText = vi.fn()
    const fillText = vi.fn()
    const fontsUsed: string[] = []
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      strokeText,
      fillText,
      textAlign: '',
      textBaseline: '',
      lineJoin: '',
      miterLimit: 0,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 0,
      _font: '',
      get font() { return this._font },
      set font(value: string) { this._font = value; fontsUsed.push(value) },
      measureText(text: string) {
        const sizeMatch = this._font.match(/(\d+(?:\.\d+)?)px/)
        const px = sizeMatch ? Number(sizeMatch[1]) : 16
        return { width: text.length * px }
      },
    } as unknown as CanvasRenderingContext2D

    expect(isNameRowActive(DEFAULT_NAME_ROW_CONFIG)).toBe(false)
    drawStudioNameRow(ctx, 1200, 1750, a5Portrait, false, [], DEFAULT_NAME_ROW_CONFIG, 4)
    expect(fillText).not.toHaveBeenCalled()

    const config = activeConfig({ text: '超级无敌可爱小宝贝', autoCount: false, count: 4, heightMm: 10, strokeEnabled: true })
    drawStudioNameRow(ctx, 1200, 1750, a5Portrait, false, [], config, 4)
    expect(strokeText).toHaveBeenCalledTimes(4)
    expect(fillText).toHaveBeenCalledTimes(4)
    // Font was shrunk below raw 10mm (~83px) so 9-character name fits cleanly inside 1/4 width (~280px)
    const lastSize = Number(fontsUsed[fontsUsed.length - 1]!.match(/(\d+(?:\.\d+)?)px/)![1])
    expect(lastSize).toBeLessThan(40)
  })
})
