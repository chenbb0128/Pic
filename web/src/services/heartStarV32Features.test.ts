import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { sheetAlpha } from './heartStarSheetTestSupport.mts'
import standaloneSource from '../../public/embedded/heart-star/standalone-templates.js?raw'
import lightingSource from '../../public/embedded/heart-star/photo-lighting.js?raw'
import beautySyncSource from '../../public/embedded/heart-star/photo-beauty-sync.js?raw'
import localCutoutSource from '../../public/embedded/heart-star/local-ai-cutout.js?raw'
import cutoutEditorSource from '../../public/embedded/heart-star/cutout-editor.js?raw'
import cloudEditorSource from '../../public/embedded/heart-star/cloud-editor.js?raw'
import toolHtml from '../../public/embedded/heart-star/index.html?raw'

describe('heart-star v3.2 integrated features', () => {
  it('registers all 8 standalone v3.2 templates with matching PNG headers and opaque photo centers', () => {
    const scope: any = {}
    new Function('globalThis', standaloneSource)(scope)
    const api = scope.HeartStarStandaloneTemplates
    expect(api.definitions).toHaveLength(8)

    const templates: Record<string, any> = {}
    const templateSources: Record<string, string> = {}
    const options: any[] = [{ value: '模板混合.png' }]
    const select = {
      options,
      querySelector: () => options[0],
      insertBefore(opt: any) { options.unshift(opt) },
    }
    vi.stubGlobal('document', { createElement: () => ({ value: '', textContent: '' }) })
    api.register({ templates, templateSources, select })
    vi.unstubAllGlobals()

    expect(Object.keys(templates)).toEqual([
      '马卡龙花园.png',
      '奶油软糖.png',
      '圣诞贴贴.png',
      '豹纹爱心.png',
      '彩色几何款.png',
      '粉蓝条纹款.png',
      '黄色星星模板.png',
      '粉色爱心星星混合.png',
    ])

    for (const def of api.definitions) {
      const cfg = templates[def.name]
      expect(cfg.clipFittedPhotos).toBe(def.name !== '黄色星星模板.png')
      const rel = def.source.split('?')[0].replace('./', '')
      const bytes = readFileSync(new URL('../../public/embedded/heart-star/' + rel, import.meta.url))
      const { width, height, alpha } = sheetAlpha(bytes)
      expect([width, height]).toEqual([cfg.w, cfg.h])
      cfg.slots.forEach((slot: any, idx: number) => {
        const pa = slot.photoArea
        const x0 = Math.max(0, Math.floor(pa.x - pa.w / 2))
        const x1 = Math.min(width - 1, Math.ceil(pa.x + pa.w / 2))
        const y0 = Math.max(0, Math.floor(pa.y - pa.h / 2))
        const y1 = Math.min(height - 1, Math.ceil(pa.y + pa.h / 2))
        if (def.name === '黄色星星模板.png' && slot.bottom) {
          // Bottom L[O]VE / Y[O]U slots sit cleanly inside the transparent O gaps without overlapping adjacent letters
          let overlap = 0
          for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
              if (alpha(x, y) >= 128) overlap++
            }
          }
          expect(overlap, `${def.name} bottom slot ${idx} letter overlap`).toBe(0)
          return
        }
        const cx = Math.round(pa.x), cy = Math.round(pa.y)
        expect(alpha(cx, cy), `${def.name} slot ${idx} center alpha`).toBeGreaterThanOrEqual(200)
        let outside = 0
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            if (alpha(x, y) < 128) outside++
          }
        }
        expect(outside, `${def.name} slot ${idx} (${slot.type}) overflow pixels`).toBe(0)
      })
    }
    const desktopStandalone = readFileSync(new URL('../../../vagaga/public/embedded/heart-star/standalone-templates.js', import.meta.url), 'utf8')
    const desktopHtml = readFileSync(new URL('../../../vagaga/public/embedded/heart-star/index.html', import.meta.url), 'utf8')
    expect(desktopStandalone).toBe(standaloneSource)
    expect(toolHtml).toContain('standalone-templates.js?v=3')
    expect(desktopHtml).toContain('standalone-templates.js?v=3')
    expect(toolHtml).toContain('HeartStarStandaloneTemplates.register')
  })

  it('whitens warm skin tones across 3 levels while preserving alpha, black hair and cloud validation', () => {
    const scope: any = {}
    new Function('globalThis', lightingSource)(scope)
    new Function('globalThis', cloudEditorSource)(scope)
    const { adjust } = scope.HeartStarPhotoLighting
    const cloud = scope.HeartStarCloudEditor

    const input = {
      width: 3,
      height: 1,
      data: new Uint8ClampedArray([
        200, 150, 125, 255, // warm skin
        20, 18, 22, 255,    // dark hair
        180, 140, 110, 0,   // transparent pixel
      ]),
    }
    const lv1 = adjust(input, 0, 1)
    const lv2 = adjust(input, 0, 2)
    const lv3 = adjust(input, 0, 3)

    const lum = (d: Uint8ClampedArray, o: number) => 0.2126 * d[o]! + 0.7152 * d[o + 1]! + 0.0722 * d[o + 2]!
    expect(lum(lv1.data, 0)).toBeGreaterThan(lum(input.data, 0))
    expect(lum(lv2.data, 0)).toBeGreaterThan(lum(lv1.data, 0))
    expect(lum(lv3.data, 0)).toBeGreaterThan(lum(lv2.data, 0))
    // Hair & transparent pixels stay intact
    expect(Array.from(lv3.data.slice(4, 8))).toEqual([20, 18, 22, 255])
    expect(Array.from(lv3.data.slice(8, 12))).toEqual([180, 140, 110, 0])

    const baseData = {
      template: { w: 200, h: 300, slots: [{ x: 40, y: 50, w: 20, h: 20 }], image: { naturalWidth: 200, naturalHeight: 300 } },
      states: [{ size: 0.62, photoWhiten: 2 }],
      photos: [null],
      settings: { width: 144, height: 210, dpi: 600 },
    }
    expect(() => cloud.validate(baseData, {})).not.toThrow()
    expect(() => cloud.validate({ ...baseData, states: [{ size: 0.62, photoWhiten: 4 }] }, {})).toThrow()
  })

  it('syncs photo scale, offsets, lighting and whitening across all slots or same-shape families', () => {
    const scope: any = {}
    new Function('globalThis', beautySyncSource)(scope)
    const sync = scope.HeartStarPhotoBeautySync

    expect(sync.photoFamily('circle')).toBe('round')
    expect(sync.photoFamily('oval')).toBe('round')
    expect(sync.photoFamily('roundRect')).toBe('square')
    expect(sync.photoFamily('heart')).toBe('heart')

    const states: any[] = [
      { imageScale: 1.35, imageDx: 12, imageDy: -8, photoLight: 80, photoWhiten: 2 },
      { imageScale: 1, imageDx: 0, imageDy: 0 },
      { imageScale: 1, imageDx: 0, imageDy: 0 },
    ]
    const slots = [{ type: 'circle' }, { type: 'oval' }, { type: 'heart' }]
    const targetSame = [0, 1, 2].filter(i => sync.slotFamily({}, states, slots, i) === sync.slotFamily({}, states, slots, 0))
    expect(targetSame).toEqual([0, 1])
    targetSame.forEach(i => sync.copyPhotoTone(states[0], states[i]))
    expect(states[1]).toEqual({ imageScale: 1.35, imageDx: 12, imageDy: -8, photoLight: 80, photoWhiten: 2 })
    expect(states[2]).toEqual({ imageScale: 1, imageDx: 0, imageDy: 0 })
  })

  it('cleans connected neutral backgrounds in local AI cutout and paints erase/restore brush segments', () => {
    const scope: any = {}
    new Function('globalThis', localCutoutSource)(scope)
    new Function('globalThis', cutoutEditorSource)(scope)

    const { removeConnectedNeutralBackground } = scope.HeartStarLocalAICutout
    const w = 80, h = 80
    const sourcePixels = new Uint8ClampedArray(w * h * 4)
    const outputPixels = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        const isSubject = x >= 25 && x < 55 && y >= 25 && y < 55
        sourcePixels[i] = isSubject ? 180 : 240
        sourcePixels[i + 1] = isSubject ? 110 : 240
        sourcePixels[i + 2] = isSubject ? 95 : 240
        sourcePixels[i + 3] = 255
        // Simulate leftover neutral background island (>=2048 px) plus subject
        outputPixels[i] = sourcePixels[i]
        outputPixels[i + 1] = sourcePixels[i + 1]
        outputPixels[i + 2] = sourcePixels[i + 2]
        outputPixels[i + 3] = (isSubject || (x < 60 && y < 50)) ? 255 : 0
      }
    }
    const imageData = { width: w, height: h, data: outputPixels }
    expect(removeConnectedNeutralBackground(sourcePixels, imageData)).toBe(true)
    expect(outputPixels[3]).toBe(0) // Neutral corner cleared
    expect(outputPixels[(40 * w + 40) * 4 + 3]).toBe(255) // Subject preserved

    const ops: string[] = []
    const fakeCtx: any = {
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      closePath() {},
      clip() {},
      fill() { ops.push('fill:' + this._comp) },
      stroke() { ops.push('stroke:' + this._comp) },
      drawImage() { ops.push('draw:' + this._comp) },
      set globalCompositeOperation(v: string) { this._comp = v },
    }
    scope.HeartStarCutoutEditor.paintSegment(fakeCtx, 100, 100, {}, 'erase', [{ x: 10, y: 10 }, { x: 20, y: 20 }], 12)
    scope.HeartStarCutoutEditor.paintSegment(fakeCtx, 100, 100, {}, 'restore', [{ x: 10, y: 10 }], 12)
    scope.HeartStarCutoutEditor.paintSegment(fakeCtx, 100, 100, {}, 'revert', [{ x: 10, y: 10 }], 12)
    expect(ops).toEqual(['stroke:destination-out', 'draw:source-over', 'draw:copy'])

    const mirrored = scope.HeartStarCutoutEditor.computeMirrorPosition(0.25, 0.75, 400, 300)
    expect(mirrored).toEqual({ u: 0.25, v: 0.75, leftPx: 100, topPx: 225 })
    const clamped = scope.HeartStarCutoutEditor.computeMirrorPosition(-0.2, 1.4, 400, 300)
    expect(clamped).toEqual({ u: 0, v: 1, leftPx: 0, topPx: 300 })
  })
})
