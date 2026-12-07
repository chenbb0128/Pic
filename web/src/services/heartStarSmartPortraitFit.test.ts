import { describe, expect, it } from 'vitest'
import backgroundSource from '../../public/embedded/heart-star/slot-background.js?raw'

function loadApi() {
  const scope: any = {}
  new Function('globalThis', 'document', backgroundSource)(scope, { createElement: () => ({ getContext: () => null }) })
  return scope.HeartStarBackground
}

function makeMask(w: number, h: number, paint: (x: number, y: number) => boolean) {
  const pixels = new Uint8ClampedArray(w * h * 4)
  let left = w, top = h, right = -1, bottom = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (paint(x, y)) {
        pixels[(y * w + x) * 4 + 3] = 255
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
      }
    }
  }
  return { pixels, w, h, left, top, right, bottom }
}

describe('smart portrait silhouette adaptation (analyzePortrait)', () => {
  it('distinguishes floating pure heads from half-body bottom-bleed cutouts', () => {
    const api = loadApi()

    // Archetype 1: pure floating round head (like d76e6e7d.png)
    const pureHead = makeMask(120, 130, (x, y) => ((x - 60) / 50) ** 2 + ((y - 65) / 56) ** 2 <= 1)
    const pureMeta = api.analyzePortrait(pureHead.pixels, pureHead.w, pureHead.left, pureHead.top, pureHead.right, pureHead.bottom)
    expect(pureMeta.bottomBleed).toBe(false)
    expect(pureMeta.fullRect).toBe(false)
    expect(pureMeta.topOrnamentH).toBe(0)
    expect(pureMeta.fillRatio).toBeGreaterThan(0.70)

    // Archetype 2: half-body hooded child with wide torso reaching bottom edge (like b75bdd70.png)
    const halfBody = makeMask(140, 150, (x, y) => {
      const inHead = ((x - 80) / 36) ** 2 + ((y - 52) / 42) ** 2 <= 1
      const inTorso = y >= 82 && x >= 12 && x <= 132
      return inHead || inTorso
    })
    const halfMeta = api.analyzePortrait(halfBody.pixels, halfBody.w, halfBody.left, halfBody.top, halfBody.right, halfBody.bottom)
    expect(halfMeta.bottomBleed).toBe(true)
    expect(halfMeta.fullRect).toBe(false)
    // Optical center shifts toward the head (x=80) rather than raw torso midpoint (x=72)
    expect(halfMeta.opticalCx).toBeGreaterThan(74)
  })

  it('discounts narrow head-top props (apples, hat tips) and ignores side pom-poms for optical centering', () => {
    const api = loadApi()

    // Archetype 3: twin-tail head with narrow top apple (like 8a24cd24.png)
    const appleGirl = makeMask(140, 150, (x, y) => {
      const inApple = ((x - 86) / 18) ** 2 + ((y - 22) / 18) ** 2 <= 1
      const inHead = ((x - 70) / 54) ** 2 + ((y - 94) / 48) ** 2 <= 1
      return inApple || inHead
    })
    const appleMeta = api.analyzePortrait(appleGirl.pixels, appleGirl.w, appleGirl.left, appleGirl.top, appleGirl.right, appleGirl.bottom)
    expect(appleMeta.bottomBleed).toBe(false)
    expect(appleMeta.topOrnamentH).toBeGreaterThan(25)
    // Optical vertical center sits lower (closer to the face y=94) than raw bbox center (~73)
    const rawCy = (appleGirl.top + appleGirl.bottom + 1) / 2
    expect(appleMeta.opticalCy).toBeGreaterThan(rawCy + 6)
    expect(appleMeta.coreH).toBeLessThan(appleGirl.bottom - appleGirl.top + 1)

    // Archetype 4: head with side Santa-hat pom-pom protruding on the left (like afdf782c.jpg)
    const santaHead = makeMask(150, 140, (x, y) => {
      const inPom = ((x - 16) / 12) ** 2 + ((y - 54) / 12) ** 2 <= 1
      const inHead = ((x - 86) / 46) ** 2 + ((y - 74) / 54) ** 2 <= 1
      return inPom || inHead
    })
    const santaMeta = api.analyzePortrait(santaHead.pixels, santaHead.w, santaHead.left, santaHead.top, santaHead.right, santaHead.bottom)
    const rawCx = (santaHead.left + santaHead.right + 1) / 2
    // Face center (x=86) is preserved instead of drifting left to rawCx (~68)
    expect(santaMeta.opticalCx).toBeGreaterThan(rawCx + 8)
  })
})
