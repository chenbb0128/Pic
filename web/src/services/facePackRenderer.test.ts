import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHRISTMAS_FACE_PACK, getFaceSlotCount } from '../domain/facePack/christmasPack'
import { defaultGlobalFaceAdjust, defaultSlotOverride } from '../domain/facePack/types'
import { computeSlotFacePlacement, estimateFaceAnchorFromPixels } from './faceAnchor'
import { computeSheetContentRect, computeSlotPixelRect, hitTestFacePackSlot } from './facePackRenderer'
import { adjustPortraitLightingPixels } from './portraitLighting'

describe('christmas face pack definition and geometry', () => {
  it('defines 12 unique slots (11 face slots + 1 center decor slot)', () => {
    expect(CHRISTMAS_FACE_PACK.slots).toHaveLength(12)
    expect(getFaceSlotCount(CHRISTMAS_FACE_PACK)).toBe(11)
    const ids = new Set(CHRISTMAS_FACE_PACK.slots.map((slot) => slot.id))
    expect(ids.size).toBe(12)
    const decor = CHRISTMAS_FACE_PACK.slots.find((slot) => slot.kind === 'decor')
    expect(decor?.id).toBe('r2c2-santa-decor')
    const afro = CHRISTMAS_FACE_PACK.slots.find((slot) => slot.id === 'r1c3-afro-wreath')
    expect(afro?.kind).toBe('open-hood')

    // Every configured official PNG asset exists under public/
    for (const slot of CHRISTMAS_FACE_PACK.slots) {
      const diskPath = path.resolve(__dirname, '../../public', slot.assetUrl.replace(/^\//, ''))
      expect(fs.existsSync(diskPath)).toBe(true)
      expect(fs.statSync(diskPath).size).toBeGreaterThan(10_000)
    }
  })

  it('estimates face anchor from alpha silhouette when photo has transparent background', () => {
    const w = 80
    const h = 80
    const rgba = new Uint8ClampedArray(w * h * 4)
    // Draw opaque baby head centered around (44, 34)
    for (let y = 14; y < 54; y++) {
      for (let x = 24; x < 64; x++) {
        const p = (y * w + x) * 4
        rgba[p] = 230
        rgba[p + 1] = 190
        rgba[p + 2] = 165
        rgba[p + 3] = 255
      }
    }
    const anchor = estimateFaceAnchorFromPixels(rgba, w, h)
    expect(anchor.source).toBe('alpha')
    expect(anchor.cx).toBeCloseTo(44 / w, 1)
    expect(anchor.cy).toBeGreaterThan(0.35)
    expect(anchor.cy).toBeLessThan(0.5)
  })

  it('estimates face anchor from YCbCr skin-tone pixels on opaque portraits', () => {
    const w = 80
    const h = 80
    const rgba = new Uint8ClampedArray(w * h * 4)
    // Fill dark blue backdrop
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 25
      rgba[i + 1] = 45
      rgba[i + 2] = 95
      rgba[i + 3] = 255
    }
    // Paint warm skin circle centered at (36, 32)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (Math.hypot(x - 36, y - 32) <= 14) {
          const p = (y * w + x) * 4
          rgba[p] = 224
          rgba[p + 1] = 172
          rgba[p + 2] = 140
        }
      }
    }
    const anchor = estimateFaceAnchorFromPixels(rgba, w, h)
    expect(anchor.source).toBe('skin')
    expect(anchor.cx).toBeCloseTo(36 / w, 1)
    expect(anchor.cy).toBeCloseTo(32 / h, 1)
  })

  it('combines global adjust, per-slot override, tilt, and detected hole accurately', () => {
    const slot = CHRISTMAS_FACE_PACK.slots.find((s) => s.id === 'r4c3-santa-beard-tilt')!
    const placement = computeSlotFacePlacement(
      { width: 1000, height: 1000 },
      { width: 400, height: 400 },
      { cx: 0.5, cy: 0.45, radiusX: 0.25, radiusY: 0.25, angleDeg: 2 },
      { ...defaultGlobalFaceAdjust(), scale: 1.1, dx: 0.05 },
      slot,
      { ...defaultSlotOverride(), scale: 0.9, dy: -0.1, rotationDeg: 5 },
    )
    // headTiltDeg (-8) + override (5) - anchorAngle (2) = -5 deg
    expect(placement.rotationRad).toBeCloseTo((-5 * Math.PI) / 180, 5)
    expect(placement.anchorSrcX).toBe(500)
    expect(placement.anchorSrcY).toBe(450)
    expect(placement.scale).toBeGreaterThan(0.4)
  })

  it('hit-tests each slot center accurately on the sheet canvas', () => {
    const paper = { widthMm: 144, heightMm: 210 }
    const canvasW = 720
    const canvasH = 1050
    const contentRect = computeSheetContentRect(
      canvasW,
      canvasH,
      paper,
      false,
      CHRISTMAS_FACE_PACK.sheetAspectRatio,
    )

    for (const slot of CHRISTMAS_FACE_PACK.slots) {
      const rect = computeSlotPixelRect(slot, contentRect)
      const hit = hitTestFacePackSlot(
        rect.x + rect.w / 2,
        rect.y + rect.h / 2,
        canvasW,
        canvasH,
        CHRISTMAS_FACE_PACK,
        paper,
        false,
      )
      expect(hit?.id).toBe(slot.id)
    }

    expect(hitTestFacePackSlot(1, 1, canvasW, canvasH, CHRISTMAS_FACE_PACK, paper, false)).toBeNull()
  })

  it('lifts portrait midtones with portrait lighting while preserving black pixels', () => {
    // 2x2 image: one pure black pixel, three dark skin midtone pixels
    const pixels = new Uint8ClampedArray([
      0, 0, 0, 255,
      110, 82, 66, 255,
      110, 82, 66, 255,
      110, 82, 66, 255,
    ])
    const lit = adjustPortraitLightingPixels(pixels, 2, 2, 40)
    expect(lit[0]).toBe(0)
    expect(lit[1]).toBe(0)
    expect(lit[2]).toBe(0)
    expect(lit[4]).toBeGreaterThan(110)
    expect(lit[5]).toBeGreaterThan(82)
    expect(() => adjustPortraitLightingPixels(pixels, 2, 2, 250)).toThrow()
  })
})
