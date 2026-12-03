import { describe, expect, it } from 'vitest'
import { analyzeHeadwearMask, analyzeOpenHoodMask } from './facePackMask'

function makeRingRgba(size: number, cx: number, cy: number, outerR: number, innerR: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - cx, y - cy)
      const p = (y * size + x) * 4
      if (dist <= outerR && dist >= innerR) {
        rgba[p] = 220
        rgba[p + 1] = 40
        rgba[p + 2] = 40
        rgba[p + 3] = 255
      }
    }
  }
  return rgba
}

describe('analyzeHeadwearMask', () => {
  it('separates exterior transparency from enclosed interior face hole and erodes outer boundary', () => {
    const size = 64
    const cx = 32
    const cy = 36
    const rgba = makeRingRgba(size, cx, cy, 24, 12)

    const result = analyzeHeadwearMask(rgba, size, size, { alphaThreshold: 16, erodePx: 2 })

    // Corner outside hood must be clipped out
    expect(result.clipMaskAlpha[0]).toBe(0)
    // Center of face hole must remain allowed so the face renders inside
    expect(result.clipMaskAlpha[cy * size + cx]).toBe(255)
    // Outer edge of the opaque rim (dist == 24) should be eroded away to prevent rectangular bleed
    expect(result.clipMaskAlpha[cy * size + (cx + 24)]).toBe(0)
    // Inner opaque rim (dist == 18) should still be allowed
    expect(result.clipMaskAlpha[cy * size + (cx + 18)]).toBe(255)

    // Hole bounds should accurately match the interior transparent circle
    expect(result.holeBounds).not.toBeNull()
    expect(result.holeBounds!.cx).toBeCloseTo(cx / size, 1)
    expect(result.holeBounds!.cy).toBeCloseTo(cy / size, 1)
    expect(result.holeBounds!.w).toBeGreaterThan(0.32)
    expect(result.holeBounds!.w).toBeLessThan(0.45)
  })

  it('returns null holeBounds when the headwear is open at the bottom (top-hat)', () => {
    const size = 64
    const rgba = new Uint8ClampedArray(size * size * 4)
    // Only fill a top band (like a Santa hat with no enclosed chin)
    for (let y = 8; y < 26; y++) {
      for (let x = 14; x < 50; x++) {
        const p = (y * size + x) * 4
        rgba[p] = 220
        rgba[p + 1] = 20
        rgba[p + 2] = 30
        rgba[p + 3] = 255
      }
    }

    const result = analyzeHeadwearMask(rgba, size, size, { erodePx: 1 })
    expect(result.holeBounds).toBeNull()
    expect(result.holePixelCount).toBe(0)
    expect(result.clipMaskAlpha[16 * size + 32]).toBe(255)
    expect(result.clipMaskAlpha[48 * size + 32]).toBe(0)
  })

  it('guards top/left/right exterior while keeping open bottom chin allowed in analyzeOpenHoodMask', () => {
    const size = 64
    const rgba = new Uint8ClampedArray(size * size * 4)
    // Horseshoe arch (open at the bottom y > 50, like r1c3-afro-wreath)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dist = Math.hypot(x - 32, y - 32)
        if (dist <= 26 && dist >= 14 && y <= 50) {
          const p = (y * size + x) * 4
          rgba[p] = 40
          rgba[p + 1] = 30
          rgba[p + 2] = 25
          rgba[p + 3] = 255
        }
      }
    }

    const openResult = analyzeOpenHoodMask(rgba, size, size, { erodePx: 1, archBottomRatio: 0.8 })
    // Top-left corner outside arch is clipped out
    expect(openResult.clipMaskAlpha[2 * size + 2]).toBe(0)
    // Center of face cavity inside arch stays allowed even though bottom is open!
    expect(openResult.clipMaskAlpha[34 * size + 32]).toBe(255)
    // Exposed bottom chin area also stays allowed for lower-chin oval rounding
    expect(openResult.clipMaskAlpha[56 * size + 32]).toBe(255)
  })
})
