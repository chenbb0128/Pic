import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { sheetAlpha } from './heartStarSheetTestSupport.mts'
import source from '../../public/embedded/heart-star/pastel-templates.js?raw'
import toolHtml from '../../public/embedded/heart-star/index.html?raw'

function loadPastelModule() {
  const scope: any = {}
  new Function('globalThis', source)(scope)
  return scope.HeartStarPastelTemplates
}

describe('Dreamy Purple & Sweet Pink-Blue A5 templates', () => {
  it('registers both 1701x2480 144x210mm templates with non-overlapping placements and centered >5mm rows', () => {
    const api = loadPastelModule()
    expect(api.definitions).toHaveLength(2)

    const templates: Record<string, any> = {}
    const templateSources: Record<string, string> = {}
    api.register({ templates, templateSources, select: null })

    const expected = [
      { name: '梦幻紫格.png', label: '梦幻紫格 · A5 竖版', total: 36, rowCounts: [4, 4, 6, 6, 6, 6, 4] },
      { name: '甜粉蓝星.png', label: '甜粉蓝星 · A5 竖版', total: 38, rowCounts: [4, 4, 5, 5, 5, 5, 5, 5] },
    ]

    for (const item of expected) {
      const cfg = templates[item.name]
      expect(cfg).toBeDefined()
      expect([cfg.w, cfg.h, cfg.widthMm, cfg.heightMm]).toEqual([1701, 2480, 144, 210])
      expect(cfg.clipFittedPhotos).toBe(true)
      expect(cfg.slots).toHaveLength(item.total)
      expect(
        Array.from({ length: item.rowCounts.length }, (_, row) => cfg.slots.filter((s: any) => s.row === row).length)
      ).toEqual(item.rowCounts)

      cfg.slots.forEach((slot: any, i: number) => {
        const art = cfg.placements[i], photo = slot.photoArea
        expect(art.x).toBeGreaterThanOrEqual(0)
        expect(art.y).toBeGreaterThanOrEqual(0)
        expect(art.x + art.w).toBeLessThanOrEqual(cfg.w)
        expect(art.y + art.h).toBeLessThanOrEqual(cfg.h)
        expect(photo.x - photo.w / 2).toBeGreaterThanOrEqual(art.x)
        expect(photo.y - photo.h / 2).toBeGreaterThanOrEqual(art.y)
        expect(photo.x + photo.w / 2).toBeLessThanOrEqual(art.x + art.w)
        expect(photo.y + photo.h / 2).toBeLessThanOrEqual(art.y + art.h)
        for (const other of cfg.placements.slice(i + 1)) {
          expect(
            art.x + art.w <= other.x ||
            other.x + other.w <= art.x ||
            art.y + art.h <= other.y ||
            other.y + other.h <= art.y
          ).toBe(true)
        }
      })

      for (let row = 0; row < item.rowCounts.length; row++) {
        const ids = cfg.slots.flatMap((slot: any, idx: number) => slot.row === row ? [idx] : [])
        const left = Math.min(...ids.map((i: number) => cfg.placements[i].x))
        const right = cfg.w - Math.max(...ids.map((i: number) => cfg.placements[i].x + cfg.placements[i].w))
        expect(Math.abs(left - right), `${item.name} row ${row} centering`).toBeLessThanOrEqual(1)
        expect(left / cfg.w * cfg.widthMm, `${item.name} row ${row} left mm`).toBeGreaterThan(5)
        expect(right / cfg.w * cfg.widthMm, `${item.name} row ${row} right mm`).toBeGreaterThan(5)
      }

      expect(toolHtml).toContain(`<option value="${item.name}">${item.label}</option>`)
    }

    // Bottom 4 I ♥ ME slots on 梦幻紫格.png must be marked bottom: true
    expect(templates['梦幻紫格.png'].slots.slice(32).every((s: any) => s.bottom === true)).toBe(true)
    expect(toolHtml).toContain('pastel-templates.js?v=2')
    expect(toolHtml).toContain('HeartStarPastelTemplates.register')
  })

  it('keeps every default photo and 1.06x dashed selection frame 100% inside painted motif silhouettes across all 74 slots', () => {
    const api = loadPastelModule()
    for (const def of api.definitions) {
      const rel = def.source.split('?')[0].replace('./', '')
      const bytes = readFileSync(new URL('../../public/embedded/heart-star/' + rel, import.meta.url))
      const { width, height, alpha } = sheetAlpha(bytes)
      expect([width, height]).toEqual([def.w, def.h])

      def.slots.forEach((slot: any, i: number) => {
        const photo = slot.photoArea
        expect([slot.x, slot.y]).toEqual([photo.x, photo.y])
        expect(slot.w * 0.62).toBeCloseTo(photo.w, 2)
        expect(slot.h * 0.62).toBeCloseTo(photo.h, 2)

        const dx = photo.w * 0.53 + 2, dy = photo.h * 0.53 + 2
        let transparent = 0
        for (let y = Math.floor(photo.y - dy); y < Math.ceil(photo.y + dy); y++) {
          for (let x = Math.floor(photo.x - dx); x < Math.ceil(photo.x + dx); x++) {
            if (alpha(x, y) < 128) transparent++
          }
        }
        expect(transparent, `${def.name} slot ${i + 1}`).toBe(0)
      })
    }
  })
})
