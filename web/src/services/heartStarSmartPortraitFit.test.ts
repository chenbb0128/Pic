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
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (paint(x, y)) {
        pixels[(y * w + x) * 4] = 240
        pixels[(y * w + x) * 4 + 1] = 160
        pixels[(y * w + x) * 4 + 2] = 180
        pixels[(y * w + x) * 4 + 3] = 255
      }
    }
  }
  return { width: w, height: h, naturalWidth: w, naturalHeight: h, pixels }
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

function makeCircleTemplate(size = 240) {
  const pad = 20, W = size + pad * 2, H = size + pad * 2
  const cx = W / 2, cy = H / 2, r = size * 0.46
  return makeMask(W, H, (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r)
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

describe('heart-star photoFrame invariance across one-click cutout', () => {
  it('keeps the exact same photoFrame position and size before and after cutout on hearts and circles', () => {
    const api = loadApi()
    const beforeCutout = makeMask(140, 140, () => true)
    const afterCutout = makeMask(140, 140, (x, y) => {
      const inApple = ((x - 70) / 14) ** 2 + ((y - 20) / 14) ** 2 <= 1
      const inCatHead = ((x - 70) / 48) ** 2 + ((y - 78) / 42) ** 2 <= 1
      const inChest = y >= 98 && x >= 18 && x <= 122
      return inApple || inCatHead || inChest
    })

    for (const [motif, type] of [[makeHeartTemplate(), 'heart'], [makeCircleTemplate(), 'circle']] as const) {
      const cfg = {
        w: motif.width,
        h: motif.height,
        slots: [{ x: motif.width / 2, y: motif.height / 2, w: 140, h: 140, type }],
        placements: [{ x: 0, y: 0, w: motif.width, h: motif.height }],
      }
      const states = [{ size: 0.62, dx: 0, dy: 0 }]

      const frameBefore = api.photoFrame(cfg, motif, states, 0, beforeCutout)
      const frameAfter = api.photoFrame(cfg, motif, states, 0, afterCutout)
      expect(frameAfter).toEqual(frameBefore)
    }
  })

  it('keeps the star photoFrame centered at the same point and strictly inside the star after cutout', () => {
    const api = loadApi()
    const star = makeStarTemplate()
    const beforeCutout = makeMask(140, 140, () => true)
    const afterCutout = makeMask(140, 140, (x, y) => {
      const inApple = ((x - 70) / 14) ** 2 + ((y - 20) / 14) ** 2 <= 1
      const inCat = ((x - 70) / 48) ** 2 + ((y - 82) / 46) ** 2 <= 1
      return inApple || inCat
    })
    const cfg = {
      w: star.width,
      h: star.height,
      slots: [{ x: star.width / 2, y: star.height / 2, w: 140, h: 140, type: 'star' }],
      placements: [{ x: 0, y: 0, w: star.width, h: star.height }],
    }
    const states = [{ size: 0.62, dx: 0, dy: 0 }]

    const frameBefore = api.photoFrame(cfg, star, states, 0, beforeCutout)
    const frameAfter = api.photoFrame(cfg, star, states, 0, afterCutout)
    expect(frameAfter.x).toBeCloseTo(frameBefore.x, 5)
    expect(frameAfter.y).toBeCloseTo(frameBefore.y, 5)
    // All 4 corners of the drawn box (at default size 0.62) stay strictly inside the star silhouette.
    const halfW = (frameAfter.w * 0.62) / 2
    const halfH = (frameAfter.h * 0.62) / 2
    for (const [cx, cy] of [
      [frameAfter.x - halfW, frameAfter.y - halfH],
      [frameAfter.x + halfW, frameAfter.y - halfH],
      [frameAfter.x - halfW, frameAfter.y + halfH],
      [frameAfter.x + halfW, frameAfter.y + halfH],
    ]) {
      const px = Math.round(cx), py = Math.round(cy)
      expect(star.pixels[(py * star.width + px) * 4 + 3]).toBeGreaterThan(200)
    }
  })
})
