import type { FacePackDefinition } from './types'

const ASSET_BASE = '/face-packs/christmas-baby'
const ASSET_VER = 'v2'

/**
 * Exact 4×3 scissor-friendly layout modeled on the target 702×1024 A5 reference sheet:
 * - Sheet aspect ratio `702 / 1024` (≈ 0.6855, matching A5 144×210 mm).
 * - Generous uniform gaps between all 4 rows and 3 columns for clean individual scissor cutting.
 * - Every slot box matches its 2× PNG's native aspect ratio so headwear never stretches.
 * - All 11 face slots default to `headTiltDeg: 0` (upright level eyes).
 */
export const CHRISTMAS_FACE_PACK: FacePackDefinition = {
  id: 'christmas-baby-12',
  name: '圣诞萌娃头套 12 联',
  subtitle: '4×3 圣诞主题套脸贴纸排版（11 款萌娃头套 + 1 个中心圣诞老人装饰）',
  defaultPaperWidthMm: 144,
  defaultPaperHeightMm: 210,
  sheetAspectRatio: 702 / 1024,
  slots: [
    // Row 1 (center Y ≈ 0.130)
    {
      id: 'r1c1-santa-hat',
      label: '经典圣诞帽',
      kind: 'top-hat',
      row: 1,
      col: 1,
      // 470×502
      box: { x: 0.0185, y: 0.0155, w: 0.309, h: 0.2262 },
      faceWindow: { cx: 0.58, cy: 0.628, w: 0.485, h: 0.5 },
      headTiltDeg: 0,
      innerShadow: 0.55,
      assetUrl: `${ASSET_BASE}/r1c1-santa-hat.png?v=${ASSET_VER}`,
      note: '顶帽型：仅裁除帽顶上方发顶，帽檐下完整保留两侧真耳朵与原生下巴。',
    },
    {
      id: 'r1c2-gingerbread',
      label: '姜饼人头套',
      kind: 'full-hood',
      row: 1,
      col: 2,
      // 426×474
      box: { x: 0.352, y: 0.0166, w: 0.296, h: 0.2258 },
      faceWindow: { cx: 0.5066, cy: 0.5932, w: 0.5282, h: 0.5021 },
      headTiltDeg: 0,
      innerShadow: 0.55,
      assetUrl: `${ASSET_BASE}/r1c2-gingerbread.png?v=${ASSET_VER}`,
      note: '全包头套：自动识别内部脸洞、完整露出齐刘海并投射帽檐立体阴影。',
    },
    {
      id: 'r1c3-afro-wreath',
      label: '圣诞爆炸头花环',
      kind: 'open-hood',
      row: 1,
      col: 3,
      // 500×500
      box: { x: 0.672, y: 0.0245, w: 0.31, h: 0.2125 },
      faceWindow: { cx: 0.496, cy: 0.642, w: 0.425, h: 0.49 },
      headTiltDeg: 0,
      innerShadow: 0.5,
      assetUrl: `${ASSET_BASE}/r1c3-afro-wreath.png?v=${ASSET_VER}`,
      note: '半包开口头套：双耳自然包入卷发拱门内，耳后自动垫深色发底，底部露原生下巴。',
    },

    // Row 2 (center Y ≈ 0.377)
    {
      id: 'r2c1-red-apple',
      label: '平安果头套',
      kind: 'full-hood',
      row: 2,
      col: 1,
      // 406×438
      box: { x: 0.0285, y: 0.2665, w: 0.289, h: 0.2138 },
      faceWindow: { cx: 0.5107, cy: 0.6549, w: 0.5616, h: 0.5342 },
      headTiltDeg: 0,
      innerShadow: 0.55,
      assetUrl: `${ASSET_BASE}/r2c1-red-apple.png?v=${ASSET_VER}`,
      note: '全包头套：亮面红苹果加绿叶，内边缘带柔和立体接触阴影。',
    },
    {
      id: 'r2c2-santa-decor',
      label: '圣诞老人与礼盒（装饰）',
      kind: 'decor',
      row: 2,
      col: 2,
      // 626×530 — compactly centered in Col 2 with generous scissor clearance!
      box: { x: 0.358, y: 0.294, w: 0.284, h: 0.1649 },
      faceWindow: { cx: 0.5, cy: 0.5, w: 0, h: 0 },
      headTiltDeg: 0,
      innerShadow: 0,
      zIndex: 2,
      assetUrl: `${ASSET_BASE}/r2c2-santa-decor.png?v=${ASSET_VER}`,
      note: '纯装饰贴纸位（独立居中留白，方便单颗剪裁）。',
    },
    {
      id: 'r2c3-teddy-hood',
      label: '泰迪熊毛绒头套',
      kind: 'full-hood',
      row: 2,
      col: 3,
      // 486×428
      box: { x: 0.672, y: 0.281, w: 0.31, h: 0.1872 },
      faceWindow: { cx: 0.5197, cy: 0.5986, w: 0.5247, h: 0.6449 },
      headTiltDeg: 0,
      innerShadow: 0.6,
      assetUrl: `${ASSET_BASE}/r2c3-teddy-hood.png?v=${ASSET_VER}`,
      note: '全包头套：焦糖绒毛小熊与彩球纽扣。',
    },

    // Row 3 (center Y ≈ 0.623)
    {
      id: 'r3c1-xmas-tree',
      label: '圣诞树头套',
      kind: 'full-hood',
      row: 3,
      col: 1,
      // 414×526
      box: { x: 0.041, y: 0.506, w: 0.264, h: 0.23 },
      faceWindow: { cx: 0.4986, cy: 0.6202, w: 0.5845, h: 0.443 },
      headTiltDeg: 0,
      innerShadow: 0.55,
      assetUrl: `${ASSET_BASE}/r3c1-xmas-tree.png?v=${ASSET_VER}`,
      note: '全包头套：毛绒圣诞树配树顶黄星与彩球。',
    },
    {
      id: 'r3c2-santa-beard-snow',
      label: '雪花圣诞帽胡子',
      kind: 'hat-beard',
      row: 3,
      col: 2,
      // 472×498
      box: { x: 0.351, y: 0.512, w: 0.298, h: 0.2156 },
      faceWindow: { cx: 0.564, cy: 0.532, w: 0.495, h: 0.45 },
      headTiltDeg: 0,
      innerShadow: 0.5,
      assetUrl: `${ASSET_BASE}/r3c2-santa-beard-snow.png?v=${ASSET_VER}`,
      cheekOverlay: 'snowflakes',
      note: '帽+胡子型：保留两侧微露小耳尖，双颊带柔粉腮红与精致六角雪花贴，八字胡下微露红唇。',
    },
    {
      id: 'r3c3-reindeer',
      label: '驯鹿毛绒头套',
      kind: 'full-hood',
      row: 3,
      col: 3,
      // 464×502
      box: { x: 0.674, y: 0.508, w: 0.306, h: 0.2269 },
      faceWindow: { cx: 0.4867, cy: 0.691, w: 0.5302, h: 0.502 },
      headTiltDeg: 0,
      innerShadow: 0.55,
      assetUrl: `${ASSET_BASE}/r3c3-reindeer.png?v=${ASSET_VER}`,
      note: '全包头套：鹿角、小耳朵和红鼻子毛绒头套。',
    },

    // Row 4 (center Y ≈ 0.870)
    {
      id: 'r4c1-gift-box',
      label: '圣诞礼盒头套',
      kind: 'full-hood',
      row: 4,
      col: 1,
      // 390×452
      box: { x: 0.033, y: 0.752, w: 0.28, h: 0.2225 },
      faceWindow: { cx: 0.4844, cy: 0.6688, w: 0.6872, h: 0.5664 },
      headTiltDeg: 0,
      innerShadow: 0.55,
      assetUrl: `${ASSET_BASE}/r4c1-gift-box.png?v=${ASSET_VER}`,
      note: '全包头套：金属红金礼盒与丝带蝴蝶结，内衬深色暗底无缝衔接。',
    },
    {
      id: 'r4c2-yellow-star',
      label: '萌星头套',
      kind: 'full-hood',
      row: 4,
      col: 2,
      // 454×466
      box: { x: 0.347, y: 0.755, w: 0.306, h: 0.2154 },
      faceWindow: { cx: 0.4859, cy: 0.6436, w: 0.5374, h: 0.5579 },
      headTiltDeg: 0,
      innerShadow: 0.5,
      assetUrl: `${ASSET_BASE}/r4c2-yellow-star.png?v=${ASSET_VER}`,
      note: '全包头套：五角星毛绒头套配豆豆眼。',
    },
    {
      id: 'r4c3-santa-beard-tilt',
      label: '歪帽圣诞胡子',
      kind: 'hat-beard',
      row: 4,
      col: 3,
      // 486×514
      box: { x: 0.678, y: 0.752, w: 0.298, h: 0.2162 },
      faceWindow: { cx: 0.576, cy: 0.548, w: 0.495, h: 0.45 },
      headTiltDeg: 0,
      innerShadow: 0.5,
      assetUrl: `${ASSET_BASE}/r4c3-santa-beard-tilt.png?v=${ASSET_VER}`,
      note: '帽+胡子型：人脸保持 0° 端正水平，帽身自然微斜，两侧保留小耳尖。',
    },
  ],
}

export const FACE_PACKS: FacePackDefinition[] = [CHRISTMAS_FACE_PACK]

export function getFaceSlotCount(pack: FacePackDefinition): number {
  return pack.slots.filter((slot) => slot.kind !== 'decor').length
}
