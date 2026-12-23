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
    expect(toolHtml).toContain('pastel-templates.js?v=4')
    expect(toolHtml).toContain('HeartStarPastelTemplates.register')
  })

  it('keeps every default photoArea strictly inside solid motif pixels across all 74 slots', () => {
    const api = loadPastelModule()
    for (const def of api.definitions) {
      const rel = def.source.split('?')[0].replace('./', '')
      const bytes = readFileSync(new URL('../../public/embedded/heart-star/' + rel, import.meta.url))
      const { width, height, alpha } = sheetAlpha(bytes)
      expect([width, height]).toEqual([def.w, def.h])

      def.slots.forEach((slot: any, i: number) => {
        const photo = slot.photoArea, art = def.placements[i]
        expect([slot.x, slot.y]).toEqual([photo.x, photo.y])
        expect(slot.w * 0.62).toBeCloseTo(photo.w, 2)
        expect(slot.h * 0.62).toBeCloseTo(photo.h, 2)
        expect(alpha(Math.round(photo.x), Math.round(photo.y)), `${def.name} slot ${i + 1} center`).toBeGreaterThanOrEqual(200)

        // Every pixel of photoArea must sit strictly inside the painted motif (0 overflow)
        const x0 = Math.max(0, Math.floor(photo.x - photo.w / 2))
        const x1 = Math.min(width - 1, Math.ceil(photo.x + photo.w / 2))
        const y0 = Math.max(0, Math.floor(photo.y - photo.h / 2))
        const y1 = Math.min(height - 1, Math.ceil(photo.y + photo.h / 2))
        let outside = 0
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            if (alpha(x, y) < 128) outside++
          }
        }
        expect(outside, `${def.name} slot ${i + 1} (${slot.type}) overflow pixels`).toBe(0)

        if (!slot.bottom) {
          const minShare = slot.type === 'star' ? 0.36 : slot.type === 'heart' ? 0.45 : slot.type === 'circle' ? 0.60 : 0.72
          expect(photo.w / art.w, `${def.name} slot ${i + 1} width share`).toBeGreaterThanOrEqual(minShare)
        }
      })
    }
  })

  it('keeps vagaga desktop client pastel templates, assets, and catalog synchronized with web', () => {
    const desktopPastel = readFileSync(new URL('../../../vagaga/public/embedded/heart-star/pastel-templates.js', import.meta.url), 'utf8')
    const desktopHtml = readFileSync(new URL('../../../vagaga/public/embedded/heart-star/index.html', import.meta.url), 'utf8')
    const desktopCatalog = JSON.parse(readFileSync(new URL('../../../vagaga/src-tauri/assets/templates.json', import.meta.url), 'utf8'))
    expect(desktopPastel).toBe(source)
    expect(desktopHtml).toContain('pastel-templates.js?v=4')
    expect(desktopHtml).toContain('<option value="梦幻紫格.png">梦幻紫格 · A5 竖版</option>')
    expect(desktopHtml).toContain('<option value="甜粉蓝星.png">甜粉蓝星 · A5 竖版</option>')
    expect(desktopCatalog.some((t: any) => t.code === 'A04' && t.id === '梦幻紫格.png' && t.legacyWebId === '模板粉色.png')).toBe(true)
    expect(desktopCatalog.some((t: any) => t.code === 'A06' && t.id === '甜粉蓝星.png' && t.legacyWebId === '模板黄色.png')).toBe(true)
    for (const file of ['dreamy-purple-template.png', 'sweet-pink-blue-template.png']) {
      const webBytes = readFileSync(new URL(`../../public/embedded/heart-star/assets/${file}`, import.meta.url))
      const desktopBytes = readFileSync(new URL(`../../../vagaga/public/embedded/heart-star/assets/${file}`, import.meta.url))
      expect(desktopBytes.equals(webBytes)).toBe(true)
    }
  })
})
