import { describe, expect, it } from 'vitest'
import backgroundSource from '../../public/embedded/heart-star/slot-background.js?raw'

class FakeCanvas {
  width = 0
  height = 0
  pixels: Uint8ClampedArray | null = null

  getContext() {
    const self = this
    return {
      drawImage(img: any, dx = 0, dy = 0, dw?: number, dh?: number) {
        if (!self.pixels || self.pixels.length !== self.width * self.height * 4) {
          self.pixels = new Uint8ClampedArray(self.width * self.height * 4)
        }
        if (img && img.pixels) {
          const srcW = img.width, srcH = img.height
          const outW = dw ?? srcW, outH = dh ?? srcH
          for (let y = 0; y < outH; y++) {
            const sy = Math.min(srcH - 1, Math.floor((y / outH) * srcH))
            const ty = Math.round(dy + y)
            if (ty < 0 || ty >= self.height) continue
            for (let x = 0; x < outW; x++) {
              const sx = Math.min(srcW - 1, Math.floor((x / outW) * srcW))
              const tx = Math.round(dx + x)
              if (tx < 0 || tx >= self.width) continue
              const si = (sy * srcW + sx) * 4, di = (ty * self.width + tx) * 4
              self.pixels[di] = img.pixels[si]
              self.pixels[di + 1] = img.pixels[si + 1]
              self.pixels[di + 2] = img.pixels[si + 2]
              self.pixels[di + 3] = img.pixels[si + 3]
            }
          }
        }
      },
      createImageData(w: number, h: number) {
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }
      },
      getImageData(sx: number, sy: number, sw: number, sh: number) {
        const out = new Uint8ClampedArray(sw * sh * 4)
        if (!self.pixels) return { width: sw, height: sh, data: out }
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            const si = ((sy + y) * self.width + (sx + x)) * 4
            const di = (y * sw + x) * 4
            out[di] = self.pixels[si]
            out[di + 1] = self.pixels[si + 1]
            out[di + 2] = self.pixels[si + 2]
            out[di + 3] = self.pixels[si + 3]
          }
        }
        return { width: sw, height: sh, data: out }
      },
      putImageData(imgData: { width: number; height: number; data: Uint8ClampedArray }, dx = 0, dy = 0) {
        if (!self.pixels || self.pixels.length !== self.width * self.height * 4) {
          self.pixels = new Uint8ClampedArray(self.width * self.height * 4)
        }
        for (let y = 0; y < imgData.height; y++) {
          for (let x = 0; x < imgData.width; x++) {
            const si = (y * imgData.width + x) * 4
            const di = ((dy + y) * self.width + (dx + x)) * 4
            self.pixels[di] = imgData.data[si]
            self.pixels[di + 1] = imgData.data[si + 1]
            self.pixels[di + 2] = imgData.data[si + 2]
            self.pixels[di + 3] = imgData.data[si + 3]
          }
        }
      },
    }
  }
}

function loadApi() {
  const scope: any = {}
  new Function('globalThis', 'document', backgroundSource)(scope, {
    createElement: () => new FakeCanvas(),
  })
  return scope.HeartStarBackground
}

function makeMask(w: number, h: number, paint: (x: number, y: number) => boolean) {
  const pixels = new Uint8ClampedArray(w * h * 4)
  let left = w, top = h, right = -1, bottom = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (paint(x, y)) {
        pixels[(y * w + x) * 4] = 240
        pixels[(y * w + x) * 4 + 1] = 160
        pixels[(y * w + x) * 4 + 2] = 180
        pixels[(y * w + x) * 4 + 3] = 255
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
      }
    }
  }
  return { width: w, height: h, naturalWidth: w, naturalHeight: h, pixels, w, h, left, top, right, bottom }
}

function makeHeartTemplate(size = 240) {
  const pad = 20, W = size + pad * 2, H = size + pad * 2
  const cx = W / 2, cy = H / 2 + size * 0.04, r = size * 0.44
  return makeMask(W, H, (x, y) => {
    const nx = (x - cx) / r
    const ny = -(y - cy) / r
    const a = nx * nx + ny * ny - 1
    return a * a * a - nx * nx * ny * ny * ny <= 0
  })
}

function makeStarTemplate(size = 240) {
  const pad = 20, W = size + pad * 2, H = size + pad * 2
  const cx = W / 2, cy = H / 2, outerR = size * 0.48, innerR = outerR * 0.42
  const verts: Array<[number, number]> = []
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5
    const rr = i % 2 === 0 ? outerR : innerR
    verts.push([cx + Math.cos(angle) * rr, cy + Math.sin(angle) * rr])
  }
  return makeMask(W, H, (x, y) => {
    let inside = false
    for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
      const [xi, yi] = verts[i], [xj, yj] = verts[j]
      if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside
    }
    return inside
  })
}

describe('smart portrait silhouette adaptation & strict containment', () => {
  it('distinguishes floating pure heads, half-body cutouts, and un-cutout fullRect photos', () => {
    const api = loadApi()

    // Archetype 1: pure floating round head
    const pureHead = makeMask(120, 130, (x, y) => ((x - 60) / 50) ** 2 + ((y - 65) / 56) ** 2 <= 1)
    const pureMeta = api.analyzePortrait(pureHead.pixels, pureHead.w, pureHead.left, pureHead.top, pureHead.right, pureHead.bottom)
    expect(pureMeta.bottomBleed).toBe(false)
    expect(pureMeta.fullRect).toBe(false)
    expect(pureMeta.topOrnamentH).toBe(0)
    expect(pureMeta.fillRatio).toBeGreaterThan(0.70)

    // Archetype 2: half-body hooded child with wide torso reaching bottom edge
    const halfBody = makeMask(140, 150, (x, y) => {
      const inHead = ((x - 80) / 36) ** 2 + ((y - 52) / 42) ** 2 <= 1
      const inTorso = y >= 82 && x >= 12 && x <= 132
      return inHead || inTorso
    })
    const halfMeta = api.analyzePortrait(halfBody.pixels, halfBody.w, halfBody.left, halfBody.top, halfBody.right, halfBody.bottom)
    expect(halfMeta.bottomBleed).toBe(true)
    expect(halfMeta.fullRect).toBe(false)
    expect(halfMeta.opticalCx).toBeGreaterThan(74)

    // Archetype 3: solid white-background / rectangular photo (even with small rounded corners)
    const rectPhoto = makeMask(140, 140, (x, y) => {
      const rx = Math.max(0, Math.abs(x - 70) - 62)
      const ry = Math.max(0, Math.abs(y - 70) - 62)
      return rx * rx + ry * ry <= 8 * 8
    })
    const rectMeta = api.analyzePortrait(rectPhoto.pixels, rectPhoto.w, rectPhoto.left, rectPhoto.top, rectPhoto.right, rectPhoto.bottom)
    expect(rectMeta.fullRect).toBe(true)
    expect(rectMeta.bottomBleed).toBe(false)
  })

  it('discounts narrow head-top props (apples) and side pom-poms for optical centering', () => {
    const api = loadApi()

    const appleGirl = makeMask(140, 150, (x, y) => {
      const inApple = ((x - 86) / 18) ** 2 + ((y - 22) / 18) ** 2 <= 1
      const inHead = ((x - 70) / 54) ** 2 + ((y - 94) / 48) ** 2 <= 1
      return inApple || inHead
    })
    const appleMeta = api.analyzePortrait(appleGirl.pixels, appleGirl.w, appleGirl.left, appleGirl.top, appleGirl.right, appleGirl.bottom)
    expect(appleMeta.bottomBleed).toBe(false)
    expect(appleMeta.topOrnamentH).toBeGreaterThan(25)
    const rawCy = (appleGirl.top + appleGirl.bottom + 1) / 2
    expect(appleMeta.opticalCy).toBeGreaterThan(rawCy + 6)

    const santaHead = makeMask(150, 140, (x, y) => {
      const inPom = ((x - 16) / 12) ** 2 + ((y - 54) / 12) ** 2 <= 1
      const inHead = ((x - 86) / 46) ** 2 + ((y - 74) / 54) ** 2 <= 1
      return inPom || inHead
    })
    const santaMeta = api.analyzePortrait(santaHead.pixels, santaHead.w, santaHead.left, santaHead.top, santaHead.right, santaHead.bottom)
    const rawCx = (santaHead.left + santaHead.right + 1) / 2
    expect(santaMeta.opticalCx).toBeGreaterThan(rawCx + 8)
  })

  it('keeps un-cutout fullRect photos out of smartPortraitLayout so they use safePhotoArea without covering hearts', () => {
    const api = loadApi()
    const heart = makeHeartTemplate(240)
    const cfg = {
      w: heart.w,
      h: heart.h,
      slots: [{ x: heart.w / 2, y: heart.h / 2, w: 140, h: 140, type: 'heart' }],
      placements: [{ x: 0, y: 0, w: heart.w, h: heart.h }],
    }
    const states = [{ size: 0.62, dx: 0, dy: 0 }]
    const whiteBgPhoto = makeMask(120, 120, () => true)
    const smart = api.analyzePortrait(whiteBgPhoto.pixels, whiteBgPhoto.w, 0, 0, 119, 119)
    const layout = api.smartPortraitLayout(cfg, heart, states, 0, whiteBgPhoto, { x: 0, y: 0, w: 120, h: 120, smart })
    expect(layout).toBeNull()
  })

  it('keeps 100% of floating-head and half-body head contours strictly INSIDE Heart and Star silhouettes', () => {
    const api = loadApi()
    const heart = makeHeartTemplate(240)
    const star = makeStarTemplate(240)

    const appleGirl = makeMask(140, 150, (x, y) => {
      const inApple = ((x - 86) / 18) ** 2 + ((y - 22) / 18) ** 2 <= 1
      const inHead = ((x - 70) / 54) ** 2 + ((y - 94) / 48) ** 2 <= 1
      return inApple || inHead
    })
    const appleSmart = api.analyzePortrait(appleGirl.pixels, appleGirl.w, appleGirl.left, appleGirl.top, appleGirl.right, appleGirl.bottom)
    const appleBounds = { x: appleGirl.left, y: appleGirl.top, w: appleGirl.right - appleGirl.left + 1, h: appleGirl.bottom - appleGirl.top + 1, smart: appleSmart }

    const halfBody = makeMask(140, 150, (x, y) => {
      const inHead = ((x - 72) / 36) ** 2 + ((y - 52) / 42) ** 2 <= 1
      const inTorso = y >= 84 && x >= 16 && x <= 126
      return inHead || inTorso
    })
    const halfSmart = api.analyzePortrait(halfBody.pixels, halfBody.w, halfBody.left, halfBody.top, halfBody.right, halfBody.bottom)
    const halfBounds = { x: halfBody.left, y: halfBody.top, w: halfBody.right - halfBody.left + 1, h: halfBody.bottom - halfBody.top + 1, smart: halfSmart }

    for (const [motif, type] of [[heart, 'heart'], [star, 'star']] as const) {
      const cfg = {
        w: motif.w,
        h: motif.h,
        slots: [{ x: motif.w / 2, y: motif.h / 2, w: 140, h: 140, type }],
        placements: [{ x: 0, y: 0, w: motif.w, h: motif.h }],
      }
      const states = [{ size: 0.62, dx: 0, dy: 0 }]

      // 1. Floating head with top apple: ALL contour points must stay strictly inside motif!
      const floatLayout = api.smartPortraitLayout(cfg, motif, states, 0, appleGirl, appleBounds)
      expect(floatLayout).not.toBeNull()
      expect(floatLayout.clipMode).toBe('full-silhouette')
      expect(appleBounds.w * floatLayout.baseRatio).toBeGreaterThan(floatLayout.comp.w * 0.35)
      for (const [px, py] of appleSmart.allPts) {
        const tx = Math.round(floatLayout.baseDrawX + px * floatLayout.baseRatio)
        const ty = Math.round(floatLayout.baseDrawY + py * floatLayout.baseRatio)
        expect(motif.pixels[(ty * motif.w + tx) * 4 + 3]).toBeGreaterThan(200)
      }

      // 2. Half-body cutout: ALL head points must stay strictly inside motif & never shrink to invisible!
      const halfLayout = api.smartPortraitLayout(cfg, motif, states, 0, halfBody, halfBounds)
      expect(halfLayout).not.toBeNull()
      expect(halfLayout.clipMode).toBe(type === 'star' ? 'star-medallion' : 'full-silhouette')
      expect(halfBounds.w * halfLayout.baseRatio).toBeGreaterThan(halfLayout.comp.w * 0.35)
      for (const [px, py] of halfSmart.headPts) {
        const tx = Math.round(halfLayout.baseDrawX + px * halfLayout.baseRatio)
        const ty = Math.round(halfLayout.baseDrawY + py * halfLayout.baseRatio)
        expect(motif.pixels[(ty * motif.w + tx) * 4 + 3]).toBeGreaterThan(200)
      }
    }
  })
})
