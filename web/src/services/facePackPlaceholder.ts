import type { FacePackSlot, SlotResolvedAsset } from '../domain/facePack/types'
import { analyzeHeadwearMask, analyzeOpenHoodMask, buildClipMaskCanvas } from './facePackMask'

const PLACEHOLDER_SIZE = 512
const MASK_ANALYSIS_MAX_SIDE = 256

const placeholderCache = new Map<string, HTMLCanvasElement>()
const resolvedAssetCache = new Map<string, SlotResolvedAsset>()
const failedOfficialUrls = new Set<string>()

function drawFluffyPuffs(
  ctx: CanvasRenderingContext2D,
  points: Array<[number, number, number]>,
  fill: string,
  highlight?: string,
): void {
  ctx.save()
  ctx.fillStyle = fill
  for (const [x, y, r] of points) {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
  if (highlight) {
    ctx.fillStyle = highlight
    for (const [x, y, r] of points) {
      ctx.beginPath()
      ctx.arc(x - r * 0.2, y - r * 0.22, r * 0.45, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.restore()
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function punchOvalHole(ctx: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number): void {
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  ctx.beginPath()
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function drawSantaHatLayer(ctx: CanvasRenderingContext2D, s: number, tilted = false): void {
  ctx.save()
  if (tilted) {
    ctx.translate(s * 0.5, s * 0.5)
    ctx.rotate((-7 * Math.PI) / 180)
    ctx.translate(-s * 0.5, -s * 0.5)
  }

  // Red velvet hat body
  const redGrad = ctx.createLinearGradient(s * 0.25, s * 0.06, s * 0.78, s * 0.45)
  redGrad.addColorStop(0, '#ef233c')
  redGrad.addColorStop(0.55, '#c8102e')
  redGrad.addColorStop(1, '#8b0b1d')
  ctx.fillStyle = redGrad
  ctx.beginPath()
  ctx.moveTo(s * 0.26, s * 0.44)
  ctx.bezierCurveTo(s * 0.25, s * 0.14, s * 0.45, s * 0.04, s * 0.64, s * 0.08)
  ctx.bezierCurveTo(s * 0.78, s * 0.12, s * 0.85, s * 0.27, s * 0.83, s * 0.41)
  ctx.lineTo(s * 0.26, s * 0.44)
  ctx.closePath()
  ctx.fill()

  // Drooping tail on left
  ctx.fillStyle = '#b91029'
  ctx.beginPath()
  ctx.moveTo(s * 0.42, s * 0.11)
  ctx.bezierCurveTo(s * 0.19, s * 0.16, s * 0.12, s * 0.36, s * 0.14, s * 0.55)
  ctx.lineTo(s * 0.26, s * 0.52)
  ctx.bezierCurveTo(s * 0.25, s * 0.37, s * 0.32, s * 0.25, s * 0.46, s * 0.2)
  ctx.closePath()
  ctx.fill()

  // Velvet highlight streak
  ctx.fillStyle = 'rgba(255,255,255,0.22)'
  ctx.beginPath()
  ctx.ellipse(s * 0.53, s * 0.17, s * 0.14, s * 0.045, -0.25, 0, Math.PI * 2)
  ctx.fill()

  // White fluffy pom-pom at left tail tip
  const pomX = s * 0.17
  const pomY = s * 0.59
  const pomGrad = ctx.createRadialGradient(pomX - s * 0.02, pomY - s * 0.02, s * 0.01, pomX, pomY, s * 0.095)
  pomGrad.addColorStop(0, '#ffffff')
  pomGrad.addColorStop(0.75, '#f1f5f9')
  pomGrad.addColorStop(1, '#cbd5e1')
  ctx.fillStyle = pomGrad
  ctx.beginPath()
  ctx.arc(pomX, pomY, s * 0.088, 0, Math.PI * 2)
  ctx.fill()

  // Fluffy white brim arched across forehead
  const brimPuffs: Array<[number, number, number]> = []
  for (let i = 0; i <= 11; i++) {
    const t = i / 11
    const bx = s * (0.24 + t * 0.62)
    const arch = Math.sin(t * Math.PI) * s * 0.11
    const by = s * 0.47 - arch
    brimPuffs.push([bx, by, s * (0.068 + (i % 2) * 0.01)])
  }
  drawFluffyPuffs(ctx, brimPuffs, '#e2e8f0')
  drawFluffyPuffs(
    ctx,
    brimPuffs.map(([x, y, r]) => [x, y - s * 0.01, r * 0.9]),
    '#ffffff',
    'rgba(255,255,255,0.9)',
  )

  ctx.restore()
}

function drawSantaBeardLayer(ctx: CanvasRenderingContext2D, s: number, tilted = false): void {
  ctx.save()
  if (tilted) {
    ctx.translate(s * 0.5, s * 0.5)
    ctx.rotate((-7 * Math.PI) / 180)
    ctx.translate(-s * 0.5, -s * 0.5)
  }

  // Fluffy rounded white beard below cheeks/chin
  const beardPuffs: Array<[number, number, number]> = []
  for (let i = 0; i <= 12; i++) {
    const t = i / 12
    const angle = 0.08 * Math.PI + t * 0.84 * Math.PI
    const bx = s * 0.54 + Math.cos(angle) * s * 0.27
    const by = s * 0.68 + Math.sin(angle) * s * 0.22
    beardPuffs.push([bx, by, s * (0.075 + Math.sin(t * Math.PI) * 0.025)])
  }
  // Fill beard interior puffs
  beardPuffs.push(
    [s * 0.42, s * 0.78, s * 0.095],
    [s * 0.54, s * 0.82, s * 0.105],
    [s * 0.66, s * 0.78, s * 0.095],
    [s * 0.54, s * 0.74, s * 0.09],
  )
  drawFluffyPuffs(ctx, beardPuffs, '#dbe4ee')
  drawFluffyPuffs(
    ctx,
    beardPuffs.map(([x, y, r]) => [x, y - s * 0.012, r * 0.88]),
    '#f8fafc',
    '#ffffff',
  )

  // Curled white mustache
  ctx.fillStyle = '#ffffff'
  ctx.strokeStyle = '#cbd5e1'
  ctx.lineWidth = s * 0.008
  // Left curl
  ctx.beginPath()
  ctx.moveTo(s * 0.54, s * 0.68)
  ctx.bezierCurveTo(s * 0.47, s * 0.63, s * 0.35, s * 0.68, s * 0.34, s * 0.73)
  ctx.bezierCurveTo(s * 0.39, s * 0.76, s * 0.49, s * 0.74, s * 0.54, s * 0.71)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
  // Right curl
  ctx.beginPath()
  ctx.moveTo(s * 0.54, s * 0.68)
  ctx.bezierCurveTo(s * 0.61, s * 0.63, s * 0.73, s * 0.68, s * 0.74, s * 0.73)
  ctx.bezierCurveTo(s * 0.69, s * 0.76, s * 0.59, s * 0.74, s * 0.54, s * 0.71)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()

  ctx.restore()
}

function drawSnowflake(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.strokeStyle = 'rgba(255,255,255,0.92)'
  ctx.lineWidth = Math.max(1.5, r * 0.22)
  ctx.lineCap = 'round'
  for (let i = 0; i < 6; i++) {
    ctx.rotate(Math.PI / 3)
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(0, -r)
    ctx.stroke()
  }
  ctx.fillStyle = '#fda4af'
  ctx.beginPath()
  ctx.arc(0, 0, r * 0.26, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function drawStarShape(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  points: number,
  outerR: number,
  innerR: number,
): void {
  ctx.beginPath()
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR
    const a = -Math.PI / 2 + (i * Math.PI) / points
    const px = cx + Math.cos(a) * r
    const py = cy + Math.sin(a) * r
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()
}

function drawPlaceholderProp(slotId: string, size = PLACEHOLDER_SIZE): HTMLCanvasElement {
  const cached = placeholderCache.get(`${slotId}@${size}`)
  if (cached) return cached

  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  const s = size

  switch (slotId) {
    case 'r1c1-santa-hat': {
      drawSantaHatLayer(ctx, s, false)
      break
    }

    case 'r1c2-gingerbread': {
      const cookieGrad = ctx.createRadialGradient(s * 0.45, s * 0.35, s * 0.08, s * 0.5, s * 0.54, s * 0.46)
      cookieGrad.addColorStop(0, '#e39a4b')
      cookieGrad.addColorStop(0.75, '#c6782d')
      cookieGrad.addColorStop(1, '#9b551a')
      ctx.fillStyle = cookieGrad
      ctx.strokeStyle = '#7c4110'
      ctx.lineWidth = s * 0.015

      // Head + arms + body + legs cookie silhouette
      ctx.beginPath()
      ctx.arc(s * 0.5, s * 0.26, s * 0.22, 0, Math.PI * 2)
      ctx.fill()
      ctx.beginPath()
      ctx.ellipse(s * 0.18, s * 0.56, s * 0.12, s * 0.09, -0.3, 0, Math.PI * 2)
      ctx.ellipse(s * 0.82, s * 0.56, s * 0.12, s * 0.09, 0.3, 0, Math.PI * 2)
      ctx.fill()
      ctx.beginPath()
      ctx.ellipse(s * 0.32, s * 0.85, s * 0.13, s * 0.11, -0.25, 0, Math.PI * 2)
      ctx.ellipse(s * 0.68, s * 0.85, s * 0.13, s * 0.11, 0.25, 0, Math.PI * 2)
      ctx.fill()
      ctx.beginPath()
      ctx.ellipse(s * 0.5, s * 0.62, s * 0.33, s * 0.32, 0, 0, Math.PI * 2)
      ctx.fill()

      // Cookie face icing
      ctx.fillStyle = '#ffffff'
      ctx.beginPath()
      ctx.arc(s * 0.42, s * 0.19, s * 0.025, 0, Math.PI * 2)
      ctx.arc(s * 0.58, s * 0.19, s * 0.025, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#ef4444'
      ctx.beginPath()
      ctx.arc(s * 0.35, s * 0.24, s * 0.02, 0, Math.PI * 2)
      ctx.arc(s * 0.65, s * 0.24, s * 0.02, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = s * 0.024
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.arc(s * 0.5, s * 0.23, s * 0.09, 0.18 * Math.PI, 0.82 * Math.PI)
      ctx.stroke()

      // Zig-zag white icing on hands & feet
      ctx.lineWidth = s * 0.018
      ctx.beginPath()
      ctx.moveTo(s * 0.13, s * 0.52)
      ctx.lineTo(s * 0.18, s * 0.58)
      ctx.lineTo(s * 0.14, s * 0.62)
      ctx.moveTo(s * 0.87, s * 0.52)
      ctx.lineTo(s * 0.82, s * 0.58)
      ctx.lineTo(s * 0.86, s * 0.62)
      ctx.moveTo(s * 0.25, s * 0.84)
      ctx.lineTo(s * 0.33, s * 0.88)
      ctx.lineTo(s * 0.38, s * 0.83)
      ctx.moveTo(s * 0.75, s * 0.84)
      ctx.lineTo(s * 0.67, s * 0.88)
      ctx.lineTo(s * 0.62, s * 0.83)
      ctx.stroke()

      // Face window cutout
      punchOvalHole(ctx, s * 0.5, s * 0.61, s * 0.22, s * 0.225)
      // Rim shading
      ctx.strokeStyle = 'rgba(110, 52, 12, 0.45)'
      ctx.lineWidth = s * 0.015
      ctx.beginPath()
      ctx.ellipse(s * 0.5, s * 0.61, s * 0.225, s * 0.23, 0, 0, Math.PI * 2)
      ctx.stroke()
      break
    }

    case 'r1c3-afro-wreath': {
      // Curly dark afro puffs around head
      const curls: Array<[number, number, number]> = []
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2
        const dist = s * (0.31 + (i % 3) * 0.045)
        const cx = s * 0.5 + Math.cos(a) * dist
        const cy = s * 0.52 + Math.sin(a) * dist * 0.88
        curls.push([cx, cy, s * (0.095 + (i % 2) * 0.02)])
      }
      // Extra top volume
      curls.push([s * 0.34, s * 0.24, s * 0.11], [s * 0.5, s * 0.2, s * 0.12], [s * 0.66, s * 0.24, s * 0.11])
      drawFluffyPuffs(ctx, curls, '#231915', '#3e2e27')

      // Ornaments: gold stars, bell, baubles, candy cane
      ctx.fillStyle = '#facc15'
      drawStarShape(ctx, s * 0.52, s * 0.17, 5, s * 0.055, s * 0.025)
      ctx.fill()
      drawStarShape(ctx, s * 0.21, s * 0.32, 5, s * 0.04, s * 0.018)
      ctx.fill()

      // Golden bell with red bow
      ctx.fillStyle = '#eab308'
      ctx.beginPath()
      ctx.arc(s * 0.35, s * 0.33, s * 0.055, Math.PI, 0)
      ctx.lineTo(s * 0.42, s * 0.4)
      ctx.lineTo(s * 0.28, s * 0.4)
      ctx.closePath()
      ctx.fill()
      ctx.fillStyle = '#dc2626'
      ctx.beginPath()
      ctx.ellipse(s * 0.32, s * 0.27, s * 0.04, s * 0.022, -0.3, 0, Math.PI * 2)
      ctx.ellipse(s * 0.39, s * 0.27, s * 0.04, s * 0.022, 0.3, 0, Math.PI * 2)
      ctx.fill()

      // Baubles
      for (const [bx, by, color] of [
        [s * 0.65, s * 0.29, '#16a34a'],
        [s * 0.22, s * 0.58, '#dc2626'],
        [s * 0.24, s * 0.73, '#ef4444'],
        [s * 0.78, s * 0.55, '#f59e0b'],
      ] as Array<[number, number, string]>) {
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(bx, by, s * 0.036, 0, Math.PI * 2)
        ctx.fill()
      }

      // Candy cane on right
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = s * 0.036
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(s * 0.76, s * 0.46)
      ctx.lineTo(s * 0.8, s * 0.31)
      ctx.arc(s * 0.765, s * 0.31, s * 0.035, 0, Math.PI, true)
      ctx.stroke()
      ctx.strokeStyle = '#ef4444'
      ctx.setLineDash([s * 0.028, s * 0.028])
      ctx.stroke()
      ctx.setLineDash([])

      // Punch lower-center face hole
      punchOvalHole(ctx, s * 0.5, s * 0.64, s * 0.235, s * 0.22)
      break
    }

    case 'r2c1-red-apple': {
      // Apple stem
      ctx.strokeStyle = '#713f12'
      ctx.lineWidth = s * 0.035
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(s * 0.5, s * 0.24)
      ctx.quadraticCurveTo(s * 0.47, s * 0.14, s * 0.43, s * 0.1)
      ctx.stroke()

      // Green leaf
      const leafGrad = ctx.createLinearGradient(s * 0.5, s * 0.2, s * 0.7, s * 0.05)
      leafGrad.addColorStop(0, '#16a34a')
      leafGrad.addColorStop(1, '#4ade80')
      ctx.fillStyle = leafGrad
      ctx.beginPath()
      ctx.moveTo(s * 0.5, s * 0.21)
      ctx.quadraticCurveTo(s * 0.56, s * 0.06, s * 0.7, s * 0.07)
      ctx.quadraticCurveTo(s * 0.65, s * 0.21, s * 0.5, s * 0.21)
      ctx.closePath()
      ctx.fill()

      // Glossy red apple body
      const appleGrad = ctx.createRadialGradient(s * 0.36, s * 0.36, s * 0.06, s * 0.5, s * 0.58, s * 0.44)
      appleGrad.addColorStop(0, '#ff4d4f')
      appleGrad.addColorStop(0.55, '#dc2626')
      appleGrad.addColorStop(1, '#881337')
      ctx.fillStyle = appleGrad
      ctx.beginPath()
      ctx.moveTo(s * 0.5, s * 0.24)
      ctx.bezierCurveTo(s * 0.24, s * 0.17, s * 0.07, s * 0.37, s * 0.11, s * 0.63)
      ctx.bezierCurveTo(s * 0.14, s * 0.87, s * 0.36, s * 0.94, s * 0.5, s * 0.91)
      ctx.bezierCurveTo(s * 0.64, s * 0.94, s * 0.86, s * 0.87, s * 0.89, s * 0.63)
      ctx.bezierCurveTo(s * 0.93, s * 0.37, s * 0.76, s * 0.17, s * 0.5, s * 0.24)
      ctx.closePath()
      ctx.fill()

      // Specular gloss highlight
      ctx.fillStyle = 'rgba(255,255,255,0.28)'
      ctx.beginPath()
      ctx.ellipse(s * 0.3, s * 0.37, s * 0.1, s * 0.045, -0.5, 0, Math.PI * 2)
      ctx.fill()

      punchOvalHole(ctx, s * 0.5, s * 0.62, s * 0.245, s * 0.225)
      break
    }

    case 'r2c2-santa-decor': {
      // Decorative Santa figurine + 2 gift boxes
      // Gift sack behind left shoulder
      ctx.fillStyle = '#c28b47'
      ctx.beginPath()
      ctx.ellipse(s * 0.25, s * 0.42, s * 0.13, s * 0.16, -0.2, 0, Math.PI * 2)
      ctx.fill()

      // Boots
      ctx.fillStyle = '#1e293b'
      ctx.beginPath()
      ctx.ellipse(s * 0.38, s * 0.8, s * 0.1, s * 0.06, 0, 0, Math.PI * 2)
      ctx.ellipse(s * 0.62, s * 0.8, s * 0.1, s * 0.06, 0, 0, Math.PI * 2)
      ctx.fill()

      // Red coat
      const coatGrad = ctx.createLinearGradient(s * 0.25, s * 0.4, s * 0.75, s * 0.78)
      coatGrad.addColorStop(0, '#ef4444')
      coatGrad.addColorStop(1, '#991b1b')
      ctx.fillStyle = coatGrad
      ctx.beginPath()
      ctx.ellipse(s * 0.5, s * 0.59, s * 0.26, s * 0.22, 0, 0, Math.PI * 2)
      ctx.fill()

      // Green mittens
      ctx.fillStyle = '#15803d'
      ctx.beginPath()
      ctx.arc(s * 0.2, s * 0.52, s * 0.06, 0, Math.PI * 2)
      ctx.arc(s * 0.8, s * 0.55, s * 0.06, 0, Math.PI * 2)
      ctx.fill()

      // Belt + gold buckle
      ctx.fillStyle = '#111827'
      ctx.fillRect(s * 0.26, s * 0.61, s * 0.48, s * 0.06)
      ctx.strokeStyle = '#facc15'
      ctx.lineWidth = s * 0.02
      ctx.strokeRect(s * 0.45, s * 0.6, s * 0.1, s * 0.08)

      // White coat hem
      ctx.fillStyle = '#f8fafc'
      drawRoundedRect(ctx, s * 0.26, s * 0.72, s * 0.48, s * 0.06, s * 0.03)
      ctx.fill()

      // Santa head
      ctx.fillStyle = '#fed7aa'
      ctx.beginPath()
      ctx.arc(s * 0.5, s * 0.34, s * 0.14, 0, Math.PI * 2)
      ctx.fill()

      // Santa hat
      ctx.fillStyle = '#dc2626'
      ctx.beginPath()
      ctx.moveTo(s * 0.35, s * 0.26)
      ctx.quadraticCurveTo(s * 0.5, s * 0.04, s * 0.72, s * 0.21)
      ctx.lineTo(s * 0.65, s * 0.27)
      ctx.closePath()
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      drawRoundedRect(ctx, s * 0.34, s * 0.22, s * 0.32, s * 0.06, s * 0.03)
      ctx.fill()
      ctx.beginPath()
      ctx.arc(s * 0.73, s * 0.23, s * 0.045, 0, Math.PI * 2)
      ctx.fill()

      // Eyes, rosy cheeks, beard
      ctx.fillStyle = '#1e293b'
      ctx.beginPath()
      ctx.arc(s * 0.45, s * 0.33, s * 0.016, 0, Math.PI * 2)
      ctx.arc(s * 0.55, s * 0.33, s * 0.016, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#fb7185'
      ctx.beginPath()
      ctx.arc(s * 0.41, s * 0.36, s * 0.022, 0, Math.PI * 2)
      ctx.arc(s * 0.59, s * 0.36, s * 0.022, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#f8fafc'
      ctx.beginPath()
      ctx.ellipse(s * 0.5, s * 0.46, s * 0.16, s * 0.12, 0, 0, Math.PI * 2)
      ctx.fill()

      // Two festive gift boxes at bottom corners
      for (const gx of [s * 0.08, s * 0.73]) {
        const gy = s * 0.76
        const gw = s * 0.19
        const gh = s * 0.18
        ctx.fillStyle = '#fef3c7'
        drawRoundedRect(ctx, gx, gy, gw, gh, s * 0.018)
        ctx.fill()
        ctx.fillStyle = '#b91c1c'
        ctx.fillRect(gx + gw * 0.4, gy, gw * 0.2, gh)
        ctx.fillRect(gx, gy + gh * 0.35, gw, gh * 0.18)
        ctx.beginPath()
        ctx.ellipse(gx + gw * 0.38, gy, gw * 0.18, gh * 0.11, -0.3, 0, Math.PI * 2)
        ctx.ellipse(gx + gw * 0.62, gy, gw * 0.18, gh * 0.11, 0.3, 0, Math.PI * 2)
        ctx.fill()
      }
      break
    }

    case 'r2c3-teddy-hood': {
      // Bear ears
      ctx.fillStyle = '#c08245'
      ctx.beginPath()
      ctx.arc(s * 0.24, s * 0.23, s * 0.14, 0, Math.PI * 2)
      ctx.arc(s * 0.76, s * 0.23, s * 0.14, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#e6b884'
      ctx.beginPath()
      ctx.arc(s * 0.24, s * 0.24, s * 0.075, 0, Math.PI * 2)
      ctx.arc(s * 0.76, s * 0.24, s * 0.075, 0, Math.PI * 2)
      ctx.fill()

      // Plush outer circle
      const furPuffs: Array<[number, number, number]> = []
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2
        furPuffs.push([s * 0.5 + Math.cos(a) * s * 0.33, s * 0.56 + Math.sin(a) * s * 0.32, s * 0.085])
      }
      drawFluffyPuffs(ctx, furPuffs, '#b87639')
      ctx.fillStyle = '#cf8f4e'
      ctx.beginPath()
      ctx.ellipse(s * 0.5, s * 0.56, s * 0.36, s * 0.35, 0, 0, Math.PI * 2)
      ctx.fill()

      // Cute wooden button & colorful pom-poms
      ctx.fillStyle = '#6b3e26'
      ctx.beginPath()
      ctx.arc(s * 0.29, s * 0.24, s * 0.055, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#d6a57a'
      ctx.beginPath()
      ctx.arc(s * 0.275, s * 0.23, s * 0.012, 0, Math.PI * 2)
      ctx.arc(s * 0.305, s * 0.25, s * 0.012, 0, Math.PI * 2)
      ctx.fill()

      for (const [px, py, color] of [
        [s * 0.14, s * 0.39, '#ef4444'],
        [s * 0.76, s * 0.27, '#38bdf8'],
        [s * 0.85, s * 0.35, '#fb7185'],
        [s * 0.16, s * 0.65, '#14b8a6'],
        [s * 0.85, s * 0.66, '#06b6d4'],
      ] as Array<[number, number, string]>) {
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(px, py, s * 0.036, 0, Math.PI * 2)
        ctx.fill()
      }

      punchOvalHole(ctx, s * 0.5, s * 0.59, s * 0.26, s * 0.24)
      break
    }

    case 'r3c1-xmas-tree': {
      // Trunk
      ctx.fillStyle = '#92400e'
      drawRoundedRect(ctx, s * 0.42, s * 0.84, s * 0.16, s * 0.11, s * 0.03)
      ctx.fill()

      // Plush green tree silhouette
      const treeGrad = ctx.createLinearGradient(s * 0.2, s * 0.18, s * 0.8, s * 0.88)
      treeGrad.addColorStop(0, '#22c55e')
      treeGrad.addColorStop(0.6, '#15803d')
      treeGrad.addColorStop(1, '#14532d')
      ctx.fillStyle = treeGrad
      ctx.beginPath()
      ctx.moveTo(s * 0.5, s * 0.16)
      ctx.bezierCurveTo(s * 0.25, s * 0.4, s * 0.09, s * 0.68, s * 0.14, s * 0.82)
      ctx.quadraticCurveTo(s * 0.5, s * 0.94, s * 0.86, s * 0.82)
      ctx.bezierCurveTo(s * 0.91, s * 0.68, s * 0.75, s * 0.4, s * 0.5, s * 0.16)
      ctx.closePath()
      ctx.fill()

      // Tree top yellow plush star
      ctx.fillStyle = '#fde047'
      ctx.strokeStyle = '#eab308'
      ctx.lineWidth = s * 0.014
      drawStarShape(ctx, s * 0.5, s * 0.15, 5, s * 0.115, s * 0.058)
      ctx.fill()
      ctx.stroke()

      // Pom-pom ornaments
      for (const [ox, oy, color] of [
        [s * 0.46, s * 0.34, '#86efac'],
        [s * 0.64, s * 0.38, '#ef4444'],
        [s * 0.32, s * 0.46, '#38bdf8'],
        [s * 0.73, s * 0.55, '#facc15'],
        [s * 0.2, s * 0.66, '#ef4444'],
        [s * 0.82, s * 0.72, '#3b82f6'],
        [s * 0.32, s * 0.83, '#f87171'],
        [s * 0.69, s * 0.83, '#a78bfa'],
      ] as Array<[number, number, string]>) {
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(ox, oy, s * 0.032, 0, Math.PI * 2)
        ctx.fill()
      }

      punchOvalHole(ctx, s * 0.5, s * 0.63, s * 0.245, s * 0.215)
      break
    }

    case 'r3c2-santa-beard-snow': {
      drawSantaHatLayer(ctx, s, false)
      drawSantaBeardLayer(ctx, s, false)
      drawSnowflake(ctx, s * 0.4, s * 0.63, s * 0.022)
      drawSnowflake(ctx, s * 0.67, s * 0.63, s * 0.022)
      break
    }

    case 'r3c3-reindeer': {
      // Antlers
      ctx.strokeStyle = '#6b3e1d'
      ctx.lineWidth = s * 0.055
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      // Left antler
      ctx.beginPath()
      ctx.moveTo(s * 0.38, s * 0.33)
      ctx.lineTo(s * 0.27, s * 0.14)
      ctx.moveTo(s * 0.32, s * 0.23)
      ctx.lineTo(s * 0.22, s * 0.21)
      ctx.moveTo(s * 0.35, s * 0.24)
      ctx.lineTo(s * 0.39, s * 0.16)
      ctx.stroke()
      // Right antler
      ctx.beginPath()
      ctx.moveTo(s * 0.62, s * 0.33)
      ctx.lineTo(s * 0.73, s * 0.14)
      ctx.moveTo(s * 0.68, s * 0.23)
      ctx.lineTo(s * 0.78, s * 0.21)
      ctx.moveTo(s * 0.65, s * 0.24)
      ctx.lineTo(s * 0.61, s * 0.16)
      ctx.stroke()

      // Side ears
      ctx.fillStyle = '#c88747'
      ctx.beginPath()
      ctx.ellipse(s * 0.17, s * 0.42, s * 0.11, s * 0.06, 0.35, 0, Math.PI * 2)
      ctx.ellipse(s * 0.83, s * 0.42, s * 0.11, s * 0.06, -0.35, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#fde6c4'
      ctx.beginPath()
      ctx.ellipse(s * 0.18, s * 0.43, s * 0.06, s * 0.03, 0.35, 0, Math.PI * 2)
      ctx.ellipse(s * 0.82, s * 0.43, s * 0.06, s * 0.03, -0.35, 0, Math.PI * 2)
      ctx.fill()

      // Main plush hood
      const deerGrad = ctx.createRadialGradient(s * 0.45, s * 0.42, s * 0.08, s * 0.5, s * 0.62, s * 0.4)
      deerGrad.addColorStop(0, '#dfa05e')
      deerGrad.addColorStop(0.75, '#be7a38')
      deerGrad.addColorStop(1, '#8c531d')
      ctx.fillStyle = deerGrad
      ctx.beginPath()
      ctx.ellipse(s * 0.5, s * 0.62, s * 0.34, s * 0.33, 0, 0, Math.PI * 2)
      ctx.fill()

      // Cute eyes & glossy red Rudolph nose
      ctx.fillStyle = '#1e1b18'
      ctx.beginPath()
      ctx.arc(s * 0.38, s * 0.38, s * 0.02, 0, Math.PI * 2)
      ctx.arc(s * 0.62, s * 0.38, s * 0.02, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#dc2626'
      ctx.beginPath()
      ctx.arc(s * 0.5, s * 0.41, s * 0.056, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = 'rgba(255,255,255,0.35)'
      ctx.beginPath()
      ctx.arc(s * 0.48, s * 0.39, s * 0.018, 0, Math.PI * 2)
      ctx.fill()

      punchOvalHole(ctx, s * 0.5, s * 0.67, s * 0.24, s * 0.22)
      break
    }

    case 'r4c1-gift-box': {
      // Metallic red gift box
      const boxGrad = ctx.createLinearGradient(s * 0.14, s * 0.2, s * 0.86, s * 0.92)
      boxGrad.addColorStop(0, '#e11d48')
      boxGrad.addColorStop(0.45, '#be123c')
      boxGrad.addColorStop(0.75, '#f43f5e')
      boxGrad.addColorStop(1, '#881337')
      ctx.fillStyle = boxGrad
      drawRoundedRect(ctx, s * 0.13, s * 0.2, s * 0.74, s * 0.73, s * 0.05)
      ctx.fill()

      // Shiny metallic vertical sheen strips
      ctx.fillStyle = 'rgba(255,255,255,0.18)'
      ctx.fillRect(s * 0.2, s * 0.2, s * 0.08, s * 0.73)
      ctx.fillRect(s * 0.74, s * 0.2, s * 0.07, s * 0.73)

      // Gold ribbon across top lid
      const goldGrad = ctx.createLinearGradient(s * 0.14, s * 0.2, s * 0.86, s * 0.36)
      goldGrad.addColorStop(0, '#f59e0b')
      goldGrad.addColorStop(0.5, '#fef08a')
      goldGrad.addColorStop(1, '#d97706')
      ctx.fillStyle = goldGrad
      ctx.fillRect(s * 0.13, s * 0.27, s * 0.74, s * 0.07)
      ctx.fillRect(s * 0.44, s * 0.2, s * 0.12, s * 0.2)

      // Ribbon bow on top
      ctx.fillStyle = '#fbbf24'
      ctx.strokeStyle = '#b45309'
      ctx.lineWidth = s * 0.012
      ctx.beginPath()
      ctx.ellipse(s * 0.37, s * 0.16, s * 0.13, s * 0.065, -0.25, 0, Math.PI * 2)
      ctx.ellipse(s * 0.63, s * 0.16, s * 0.13, s * 0.065, 0.25, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(s * 0.5, s * 0.17, s * 0.048, 0, Math.PI * 2)
      ctx.fill()

      // Holly leaves on upper left corner
      ctx.fillStyle = '#15803d'
      ctx.beginPath()
      ctx.ellipse(s * 0.22, s * 0.35, s * 0.09, s * 0.045, -0.6, 0, Math.PI * 2)
      ctx.ellipse(s * 0.29, s * 0.39, s * 0.08, s * 0.04, 0.3, 0, Math.PI * 2)
      ctx.fill()

      // Punch rounded-rectangle face window
      ctx.save()
      ctx.globalCompositeOperation = 'destination-out'
      drawRoundedRect(ctx, s * 0.23, s * 0.42, s * 0.54, s * 0.47, s * 0.08)
      ctx.fill()
      ctx.restore()

      // Gold inner window trim
      ctx.strokeStyle = '#fde68a'
      ctx.lineWidth = s * 0.014
      drawRoundedRect(ctx, s * 0.23, s * 0.42, s * 0.54, s * 0.47, s * 0.08)
      ctx.stroke()
      break
    }

    case 'r4c2-yellow-star': {
      const starGrad = ctx.createRadialGradient(s * 0.44, s * 0.38, s * 0.08, s * 0.5, s * 0.56, s * 0.46)
      starGrad.addColorStop(0, '#fef08a')
      starGrad.addColorStop(0.6, '#facc15')
      starGrad.addColorStop(1, '#eab308')
      ctx.fillStyle = starGrad
      ctx.strokeStyle = '#ca8a04'
      ctx.lineWidth = s * 0.014
      ctx.lineJoin = 'round'
      drawStarShape(ctx, s * 0.5, s * 0.54, 5, s * 0.45, s * 0.29)
      ctx.fill()
      ctx.stroke()

      // Cute bean eyes above face hole
      ctx.fillStyle = '#1f2937'
      ctx.beginPath()
      ctx.arc(s * 0.41, s * 0.32, s * 0.025, 0, Math.PI * 2)
      ctx.arc(s * 0.59, s * 0.32, s * 0.025, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.beginPath()
      ctx.arc(s * 0.402, s * 0.312, s * 0.008, 0, Math.PI * 2)
      ctx.arc(s * 0.582, s * 0.312, s * 0.008, 0, Math.PI * 2)
      ctx.fill()

      punchOvalHole(ctx, s * 0.5, s * 0.63, s * 0.23, s * 0.22)
      break
    }

    case 'r4c3-santa-beard-tilt': {
      drawSantaHatLayer(ctx, s, true)
      drawSantaBeardLayer(ctx, s, true)
      break
    }

    default: {
      ctx.fillStyle = '#f43f5e'
      ctx.beginPath()
      ctx.arc(s * 0.5, s * 0.5, s * 0.42, 0, Math.PI * 2)
      ctx.fill()
      punchOvalHole(ctx, s * 0.5, s * 0.56, s * 0.24, s * 0.22)
      break
    }
  }

  placeholderCache.set(`${slotId}@${size}`, canvas)
  return canvas
}

function loadImageUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`Unable to load ${url}`))
    img.src = url
  })
}

function analyzeSourceForSlot(
  slot: FacePackSlot,
  source: HTMLImageElement | HTMLCanvasElement,
): { clipMaskCanvas: HTMLCanvasElement | null; detectedHole: SlotResolvedAsset['detectedHole'] } {
  if (slot.kind !== 'full-hood' && slot.kind !== 'open-hood') {
    return { clipMaskCanvas: null, detectedHole: null }
  }
  const srcW = source instanceof HTMLImageElement ? source.naturalWidth : source.width
  const srcH = source instanceof HTMLImageElement ? source.naturalHeight : source.height
  if (srcW < 2 || srcH < 2) {
    return { clipMaskCanvas: null, detectedHole: null }
  }

  const scale = Math.min(1, MASK_ANALYSIS_MAX_SIDE / Math.max(srcW, srcH))
  const w = Math.max(16, Math.round(srcW * scale))
  const h = Math.max(16, Math.round(srcH * scale))
  const probe = document.createElement('canvas')
  probe.width = w
  probe.height = h
  const ctx = probe.getContext('2d', { willReadFrequently: true })
  if (!ctx) return { clipMaskCanvas: null, detectedHole: null }

  ctx.drawImage(source, 0, 0, w, h)
  try {
    const pixels = ctx.getImageData(0, 0, w, h).data
    const analysis =
      slot.kind === 'open-hood'
        ? analyzeOpenHoodMask(pixels, w, h, { alphaThreshold: 16, erodePx: 2 })
        : analyzeHeadwearMask(pixels, w, h, { alphaThreshold: 16, erodePx: 2 })
    const clipMaskCanvas = buildClipMaskCanvas(analysis)
    return { clipMaskCanvas, detectedHole: analysis.holeBounds }
  } catch {
    return { clipMaskCanvas: null, detectedHole: null }
  } finally {
    probe.width = 0
    probe.height = 0
  }
}

export async function resolveSlotAsset(
  slot: FacePackSlot,
  customAssetUrl?: string,
): Promise<SlotResolvedAsset> {
  const cacheKey = `${slot.id}::${customAssetUrl || slot.assetUrl}`
  const existing = resolvedAssetCache.get(cacheKey)
  if (existing) return existing

  let source: HTMLImageElement | HTMLCanvasElement | null = null
  let isCustomAsset = false
  let isPlaceholder = false

  if (customAssetUrl) {
    try {
      source = await loadImageUrl(customAssetUrl)
      isCustomAsset = true
    } catch {
      source = null
    }
  }

  if (!source && slot.assetUrl && !failedOfficialUrls.has(slot.assetUrl)) {
    try {
      source = await loadImageUrl(slot.assetUrl)
    } catch {
      failedOfficialUrls.add(slot.assetUrl)
    }
  }

  if (!source) {
    source = drawPlaceholderProp(slot.id, PLACEHOLDER_SIZE)
    isPlaceholder = true
  }

  const width = source instanceof HTMLImageElement ? source.naturalWidth : source.width
  const height = source instanceof HTMLImageElement ? source.naturalHeight : source.height
  const { clipMaskCanvas, detectedHole } = analyzeSourceForSlot(slot, source)

  const resolved: SlotResolvedAsset = {
    slotId: slot.id,
    source,
    width,
    height,
    isCustomAsset,
    isPlaceholder,
    clipMaskCanvas,
    detectedHole,
  }
  resolvedAssetCache.set(cacheKey, resolved)
  return resolved
}

export function clearCustomSlotAssetCache(slotId: string): void {
  for (const key of resolvedAssetCache.keys()) {
    if (key.startsWith(`${slotId}::`)) resolvedAssetCache.delete(key)
  }
}

export function getPlaceholderCanvas(slotId: string, size = PLACEHOLDER_SIZE): HTMLCanvasElement {
  return drawPlaceholderProp(slotId, size)
}
