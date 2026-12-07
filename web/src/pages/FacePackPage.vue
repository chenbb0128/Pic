<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { CHRISTMAS_FACE_PACK, getFaceSlotCount } from '../domain/facePack/christmasPack'
import {
  defaultFaceAnchor,
  defaultGlobalFaceAdjust,
  defaultSlotOverride,
  type FaceAnchor,
  type FacePackSlot,
  type GlobalFaceAdjust,
  type SlotResolvedAsset,
  type SlotTransformOverride,
} from '../domain/facePack/types'
import { exportSize } from '../domain/studio/exportSize'
import type { PaperSize } from '../domain/studio/layout'
import { detectFaceAnchor } from '../services/faceAnchor'
import { requestFaceCutout } from '../services/faceCutoutClient'
import { clearCustomSlotAssetCache, resolveSlotAsset } from '../services/facePackPlaceholder'
import {
  computeSheetContentRect,
  computeSlotPixelRect,
  exportFacePackPng,
  hitTestFacePackSlot,
  renderFacePackSheet,
  type SlotPhotoEntry,
} from '../services/facePackRenderer'
import { hasHeartStarAccess, rememberHeartStarAccess } from '../services/heartStarAccess'
import { DEFAULT_PORTRAIT_LIGHTING } from '../services/portraitLighting'
import { downloadBlob, loadLocalImage, type LocalImage } from '../services/studioImage'
import {
  composeFooterText,
  DEFAULT_FOOTER_PREFIX,
  FOOTER_PREFIXES,
  normalizeSheetCount,
  numberedPaper,
  type FooterPrefix,
} from '../services/studioNumbering'

// ---- Access Gate (shares store tool session with /tools/heart-star) ----
const password = ref('')
const unlocked = ref(false)
const checkingAccess = ref(false)
const authError = ref('')

async function unlock(): Promise<void> {
  if (checkingAccess.value) return
  authError.value = ''
  checkingAccess.value = true
  try {
    await rememberHeartStarAccess(password.value)
    unlocked.value = true
    await loadPackAssets()
  } catch (cause) {
    authError.value = cause instanceof Error ? cause.message : '访问验证失败，请重试。'
  } finally {
    password.value = ''
    checkingAccess.value = false
  }
}

// ---- Studio State ----
const pack = CHRISTMAS_FACE_PACK
const faceSlotCount = getFaceSlotCount(pack)

const primaryFile = ref<File | null>(null)
const primaryOriginalEntry = ref<SlotPhotoEntry | null>(null)
const primaryCutoutEntry = ref<SlotPhotoEntry | null>(null)
const useCutoutPrimary = ref(false)
const cutoutBusy = ref(false)

const primaryEntry = computed<SlotPhotoEntry | null>(() => {
  if (useCutoutPrimary.value && primaryCutoutEntry.value) return primaryCutoutEntry.value
  return primaryOriginalEntry.value
})

const slotEntries = reactive<Record<string, SlotPhotoEntry | undefined>>({})
const slotOverrides = reactive<Record<string, SlotTransformOverride>>({})
const slotAssets = reactive<Record<string, SlotResolvedAsset | undefined>>({})
const customAssetUrls = reactive<Record<string, string | undefined>>({})

const globalAdjust = reactive<GlobalFaceAdjust>(defaultGlobalFaceAdjust())
const lightingStrength = ref(DEFAULT_PORTRAIT_LIGHTING)
const blushStrength = ref(30)
const innerShadowEnabled = ref(true)
const cheekStickersEnabled = ref(true)
const previewBackdrop = ref<'dark' | 'checker' | 'white'>('dark')
const watermarkEnabled = ref(false)
const watermarkText = ref('仅供确认 · 禁止盗用')

const selectedSlotId = ref<string | null>(null)
const hoveredSlotId = ref<string | null>(null)
const draggingDropSlotId = ref<string | null>(null)
const pageDragActive = ref(false)
const sidebarDropHover = ref(false)

const statusMessage = ref('')
const errorMessage = ref('')
const exporting = ref(false)
const exportProgress = ref('')

// Paper & numbering settings
type FacePackPaperPreset = 'A5' | 'A4' | 'A6' | 'custom'
const paperPreset = ref<FacePackPaperPreset>('A5')
const customWidthMm = ref(pack.defaultPaperWidthMm)
const customHeightMm = ref(pack.defaultPaperHeightMm)
const dpi = ref<300 | 600>(300)

const numberingEnabled = ref(false)
const footerPrefix = ref<FooterPrefix>(DEFAULT_FOOTER_PREFIX)
const footerNumber = ref('')
const sheetTotal = ref<number | ''>('')
const sheetIndex = ref<number | ''>('')

const activePaper = computed<PaperSize>(() => {
  if (paperPreset.value === 'A4') return { widthMm: 210, heightMm: 293 }
  if (paperPreset.value === 'A6') return { widthMm: 105, heightMm: 144 }
  if (paperPreset.value === 'custom') {
    const w = Math.max(50, Math.min(420, Number(customWidthMm.value) || pack.defaultPaperWidthMm))
    const h = Math.max(50, Math.min(420, Number(customHeightMm.value) || pack.defaultPaperHeightMm))
    return { widthMm: w, heightMm: h }
  }
  return { widthMm: pack.defaultPaperWidthMm, heightMm: pack.defaultPaperHeightMm }
})

const outputPaper = computed<PaperSize>(() => numberedPaper(activePaper.value, numberingEnabled.value))
const outputPixels = computed(() => exportSize(outputPaper.value, dpi.value))

const composedFooter = computed(() =>
  composeFooterText(footerPrefix.value, footerNumber.value.trim(), {
    total: normalizeSheetCount(sheetTotal.value),
    index: normalizeSheetCount(sheetIndex.value),
  }),
)

const selectedSlot = computed<FacePackSlot | null>(
  () => pack.slots.find((slot) => slot.id === selectedSlotId.value) ?? null,
)

const selectedSlotOverride = computed<SlotTransformOverride>(() => {
  const id = selectedSlotId.value
  if (!id) return defaultSlotOverride()
  if (!slotOverrides[id]) slotOverrides[id] = defaultSlotOverride()
  return slotOverrides[id]!
})

const customAssetCount = computed(() =>
  pack.slots.filter((slot) => slotAssets[slot.id]?.isCustomAsset).length,
)

const officialAssetCount = computed(() =>
  pack.slots.filter((slot) => slotAssets[slot.id] && !slotAssets[slot.id]?.isPlaceholder).length,
)

const customPhotoSlotCount = computed(() =>
  pack.slots.filter((slot) => slot.kind !== 'decor' && Boolean(slotEntries[slot.id])).length,
)

// Track created object URLs for clean unmount disposal
const managedObjectUrls = new Set<string>()
function trackUrl(url: string): void {
  if (url.startsWith('blob:')) managedObjectUrls.add(url)
}
function releaseUrl(url?: string): void {
  if (!url) return
  if (managedObjectUrls.has(url)) {
    URL.revokeObjectURL(url)
    managedObjectUrls.delete(url)
  }
}

// ---- Asset Loading ----
const assetsReady = ref(false)
async function loadPackAssets(): Promise<void> {
  if (typeof document === 'undefined') return
  const results = await Promise.all(
    pack.slots.map((slot) => resolveSlotAsset(slot, customAssetUrls[slot.id])),
  )
  for (const resolved of results) {
    slotAssets[resolved.slotId] = resolved
  }
  assetsReady.value = true
  scheduleRender()
}

// ---- Canvas Preview & Interactive Manipulation ----
const previewCanvas = ref<HTMLCanvasElement | null>(null)
const PREVIEW_MAX_HEIGHT = 1120
let renderScheduled = false

function getPreviewDimensions(): { width: number; height: number } {
  const p = outputPaper.value
  const ratio = p.widthMm / p.heightMm
  if (ratio <= 1) {
    const height = PREVIEW_MAX_HEIGHT
    const width = Math.max(320, Math.round(height * ratio))
    return { width, height }
  }
  const width = PREVIEW_MAX_HEIGHT
  const height = Math.max(320, Math.round(width / ratio))
  return { width, height }
}

function drawPreviewNow(): void {
  renderScheduled = false
  const canvas = previewCanvas.value
  if (!canvas || !unlocked.value) return
  const { width, height } = getPreviewDimensions()
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const ctx = canvas.getContext('2d', { alpha: true })
  if (!ctx) return
  ctx.clearRect(0, 0, width, height)
  renderFacePackSheet(ctx, width, height, {
    pack,
    paper: activePaper.value,
    primaryEntry: primaryEntry.value,
    slotEntries,
    slotAssets,
    globalAdjust,
    slotOverrides,
    lightingStrength: lightingStrength.value,
    blushStrength: blushStrength.value,
    innerShadowEnabled: innerShadowEnabled.value,
    cheekStickersEnabled: cheekStickersEnabled.value,
    numberingEnabled: numberingEnabled.value,
    footerText: composedFooter.value,
    previewMode: true,
    selectedSlotId: selectedSlotId.value,
    hoveredSlotId: draggingDropSlotId.value ?? hoveredSlotId.value,
    watermark: watermarkEnabled.value
      ? { enabled: true, text: watermarkText.value, opacity: 22 }
      : undefined,
  })
}

function scheduleRender(): void {
  if (typeof window === 'undefined' || renderScheduled) return
  renderScheduled = true
  requestAnimationFrame(drawPreviewNow)
}

watch(
  [
    unlocked,
    assetsReady,
    primaryEntry,
    lightingStrength,
    blushStrength,
    innerShadowEnabled,
    cheekStickersEnabled,
    watermarkEnabled,
    watermarkText,
    selectedSlotId,
    hoveredSlotId,
    draggingDropSlotId,
    activePaper,
    numberingEnabled,
    composedFooter,
  ],
  () => scheduleRender(),
)
watch(globalAdjust, () => scheduleRender(), { deep: true })
watch(slotOverrides, () => scheduleRender(), { deep: true })
watch(slotEntries, () => scheduleRender(), { deep: true })

// ---- File Upload Handlers ----
const primaryInput = ref<HTMLInputElement | null>(null)
const batchInput = ref<HTMLInputElement | null>(null)
const slotPhotoInput = ref<HTMLInputElement | null>(null)
const slotAssetInput = ref<HTMLInputElement | null>(null)

async function createPhotoEntry(file: File): Promise<SlotPhotoEntry> {
  const photo: LocalImage = await loadLocalImage(file)
  trackUrl(photo.url)
  const anchor = await detectFaceAnchor(photo.image)
  return { photo, anchor: { ...anchor }, initialAnchor: { ...anchor } }
}

async function applyPrimaryFile(file: File): Promise<void> {
  errorMessage.value = ''
  statusMessage.value = '正在读取照片并定位五官…'
  try {
    const entry = await createPhotoEntry(file)
    releaseUrl(primaryOriginalEntry.value?.photo.url)
    releaseUrl(primaryCutoutEntry.value?.photo.url)
    primaryFile.value = file
    primaryOriginalEntry.value = entry
    primaryCutoutEntry.value = null
    useCutoutPrimary.value = false
    const sourceText =
      entry.anchor.source === 'native'
        ? '已由浏览器人脸检测自动对齐'
        : entry.anchor.source === 'alpha'
          ? '已识别透明底人头轮廓'
          : entry.anchor.source === 'skin'
            ? '已自动估算五官区域（可拖动左上方框微调）'
            : '已应用默认居中锚点（可拖动左上方框对齐）'
    statusMessage.value = `主图已套用到全部 ${faceSlotCount} 个头套：${sourceText}。`
    scheduleRender()
  } catch (cause) {
    errorMessage.value = cause instanceof Error ? cause.message : '照片读取失败，请重试。'
    statusMessage.value = ''
  }
}

async function onPrimaryFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await applyPrimaryFile(file)
}

async function applyBatchFiles(files: File[]): Promise<void> {
  if (!files.length) return
  errorMessage.value = ''
  statusMessage.value = `正在批量导入 ${files.length} 张表情照片…`
  try {
    const entries: SlotPhotoEntry[] = []
    for (const file of files) {
      entries.push(await createPhotoEntry(file))
    }
    if (!primaryOriginalEntry.value && entries[0]) {
      primaryFile.value = files[0] ?? null
      primaryOriginalEntry.value = {
        photo: entries[0].photo,
        anchor: { ...entries[0].anchor },
        initialAnchor: { ...(entries[0].initialAnchor ?? entries[0].anchor) },
      }
    }
    const faceSlots = pack.slots.filter((slot) => slot.kind !== 'decor')
    faceSlots.forEach((slot, index) => {
      const picked = entries[index % entries.length]!
      slotEntries[slot.id] = {
        photo: picked.photo,
        anchor: { ...picked.anchor },
        initialAnchor: { ...(picked.initialAnchor ?? picked.anchor) },
      }
    })
    statusMessage.value = `已将 ${files.length} 张表情照片循环填入 ${faceSlots.length} 个头套。`
    scheduleRender()
  } catch (cause) {
    errorMessage.value = cause instanceof Error ? cause.message : '批量导入照片失败。'
    statusMessage.value = ''
  }
}

async function onBatchFilesChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length) await applyBatchFiles(files)
}

async function setSlotCustomPhoto(slotId: string, file: File): Promise<void> {
  const slot = pack.slots.find((item) => item.id === slotId)
  if (!slot || slot.kind === 'decor') return
  errorMessage.value = ''
  statusMessage.value = `正在为「${slot.label}」更换单独照片…`
  try {
    const entry = await createPhotoEntry(file)
    slotEntries[slotId] = entry
    slotOverrides[slotId] = defaultSlotOverride()
    selectedSlotId.value = slotId
    statusMessage.value = `已为「${slot.label}」更换独立表情照片。`
    scheduleRender()
  } catch (cause) {
    errorMessage.value = cause instanceof Error ? cause.message : '更换照片失败。'
    statusMessage.value = ''
  }
}

async function onSlotPhotoChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file && selectedSlotId.value) {
    await setSlotCustomPhoto(selectedSlotId.value, file)
  }
}

function clearSlotCustomPhoto(slotId: string): void {
  if (!slotEntries[slotId]) return
  delete slotEntries[slotId]
  statusMessage.value = '已恢复该头套跟随主图。'
  scheduleRender()
}

function clearAllCustomPhotos(): void {
  for (const slot of pack.slots) {
    delete slotEntries[slot.id]
  }
  statusMessage.value = '全部头套已恢复统一跟随主图。'
  scheduleRender()
}

async function onSlotAssetChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const slot = selectedSlot.value
  if (!file || !slot) return
  if (!['image/png', 'image/webp'].includes(file.type)) {
    errorMessage.value = '头套素材请使用透明背景 PNG 或 WebP 图片。'
    return
  }
  errorMessage.value = ''
  const prevUrl = customAssetUrls[slot.id]
  const nextUrl = URL.createObjectURL(file)
  trackUrl(nextUrl)
  customAssetUrls[slot.id] = nextUrl
  clearCustomSlotAssetCache(slot.id)
  const resolved = await resolveSlotAsset(slot, nextUrl)
  slotAssets[slot.id] = resolved
  releaseUrl(prevUrl)
  const holeNote =
    slot.kind === 'full-hood'
      ? resolved.detectedHole
        ? '（已自动识别外轮廓防漏边与内部脸洞）'
        : '（未检测到闭合脸洞，使用预设脸窗）'
      : ''
  statusMessage.value = `已临时替换「${slot.label}」头套素材${holeNote}。`
  scheduleRender()
}

async function resetSlotAsset(slot: FacePackSlot): Promise<void> {
  const prevUrl = customAssetUrls[slot.id]
  delete customAssetUrls[slot.id]
  clearCustomSlotAssetCache(slot.id)
  slotAssets[slot.id] = await resolveSlotAsset(slot)
  releaseUrl(prevUrl)
  statusMessage.value = `已恢复「${slot.label}」默认头套素材。`
  scheduleRender()
}

async function runPrimaryCutout(): Promise<void> {
  if (!primaryFile.value || cutoutBusy.value) return
  if (primaryCutoutEntry.value) {
    useCutoutPrimary.value = !useCutoutPrimary.value
    statusMessage.value = useCutoutPrimary.value ? '已切换为 AI 抠图去底主图。' : '已切换回原始主图。'
    scheduleRender()
    return
  }
  errorMessage.value = ''
  cutoutBusy.value = true
  statusMessage.value = '正在调用门店 AI 抠图去底（首次约 3–8 秒）…'
  try {
    const cutoutImage = await requestFaceCutout(primaryFile.value)
    trackUrl(cutoutImage.url)
    const anchor = await detectFaceAnchor(cutoutImage.image)
    primaryCutoutEntry.value = { photo: cutoutImage, anchor: { ...anchor }, initialAnchor: { ...anchor } }
    useCutoutPrimary.value = true
    statusMessage.value = 'AI 抠人头去底完成！顶帽款和胡子款边缘更自然。'
    scheduleRender()
  } catch (cause) {
    errorMessage.value = cause instanceof Error ? cause.message : 'AI 抠图失败，请重试。'
    statusMessage.value = ''
  } finally {
    cutoutBusy.value = false
  }
}

// ---- Primary Photo Interactive Anchor Calibrator ("1 Box Controls All 11") ----
const calibratorBox = ref<HTMLDivElement | null>(null)
let anchorDragMode: 'move' | 'resize' | null = null
let anchorDragStart = { clientX: 0, clientY: 0, anchor: defaultFaceAnchor() }

function currentAnchor(): FaceAnchor {
  return primaryEntry.value?.anchor ?? defaultFaceAnchor()
}

function startAnchorDrag(mode: 'move' | 'resize', event: PointerEvent): void {
  if (!primaryEntry.value || !calibratorBox.value) return
  event.preventDefault()
  event.stopPropagation()
  anchorDragMode = mode
  anchorDragStart = {
    clientX: event.clientX,
    clientY: event.clientY,
    anchor: { ...primaryEntry.value.anchor },
  }
  window.addEventListener('pointermove', onAnchorPointerMove)
  window.addEventListener('pointerup', stopAnchorDrag)
}

function onAnchorPointerMove(event: PointerEvent): void {
  if (!anchorDragMode || !primaryEntry.value || !calibratorBox.value) return
  const rect = calibratorBox.value.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  const dx = (event.clientX - anchorDragStart.clientX) / rect.width
  const dy = (event.clientY - anchorDragStart.clientY) / rect.height
  const a = primaryEntry.value.anchor
  if (anchorDragMode === 'move') {
    a.cx = Math.max(0.08, Math.min(0.92, anchorDragStart.anchor.cx + dx))
    a.cy = Math.max(0.08, Math.min(0.92, anchorDragStart.anchor.cy + dy))
  } else {
    a.radiusX = Math.max(0.08, Math.min(0.48, anchorDragStart.anchor.radiusX + dx))
    a.radiusY = Math.max(0.08, Math.min(0.48, anchorDragStart.anchor.radiusY + dy))
  }
  a.source = 'manual'
  scheduleRender()
}

function stopAnchorDrag(): void {
  anchorDragMode = null
  if (typeof window !== 'undefined') {
    window.removeEventListener('pointermove', onAnchorPointerMove)
    window.removeEventListener('pointerup', stopAnchorDrag)
  }
}

function setPrimaryAnchorAngle(event: Event): void {
  if (!primaryEntry.value) return
  const value = Number((event.target as HTMLInputElement).value) || 0
  primaryEntry.value.anchor.angleDeg = Math.max(-25, Math.min(25, value))
  primaryEntry.value.anchor.source = 'manual'
  scheduleRender()
}

// ---- Canvas Direct Slot Drag / Wheel / Drop ----
let canvasDragState: {
  slotId: string
  startClientX: number
  startClientY: number
  startDx: number
  startDy: number
  slotPixelW: number
  slotPixelH: number
  canvasRectW: number
  canvasRectH: number
} | null = null

function canvasPointFromEvent(event: MouseEvent | DragEvent): { x: number; y: number } | null {
  const canvas = previewCanvas.value
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return {
    x: ((event.clientX - rect.left) / rect.width) * canvas.width,
    y: ((event.clientY - rect.top) / rect.height) * canvas.height,
  }
}

function onCanvasPointerDown(event: PointerEvent): void {
  const canvas = previewCanvas.value
  const pt = canvasPointFromEvent(event)
  if (!canvas || !pt) return
  const slot = hitTestFacePackSlot(
    pt.x,
    pt.y,
    canvas.width,
    canvas.height,
    pack,
    activePaper.value,
    numberingEnabled.value,
  )
  if (!slot) {
    selectedSlotId.value = null
    return
  }
  selectedSlotId.value = slot.id
  if (slot.kind === 'decor') return
  if (!slotOverrides[slot.id]) slotOverrides[slot.id] = defaultSlotOverride()

  const contentRect = computeSheetContentRect(
    canvas.width,
    canvas.height,
    activePaper.value,
    numberingEnabled.value,
    pack.sheetAspectRatio,
  )
  const slotRect = computeSlotPixelRect(slot, contentRect)
  const domRect = canvas.getBoundingClientRect()
  const win = slot.kind === 'full-hood' && slotAssets[slot.id]?.detectedHole
    ? slotAssets[slot.id]!.detectedHole!
    : slot.faceWindow

  canvasDragState = {
    slotId: slot.id,
    startClientX: event.clientX,
    startClientY: event.clientY,
    startDx: slotOverrides[slot.id]!.dx,
    startDy: slotOverrides[slot.id]!.dy,
    slotPixelW: Math.max(12, slotRect.w * win.w),
    slotPixelH: Math.max(12, slotRect.h * win.h),
    canvasRectW: domRect.width,
    canvasRectH: domRect.height,
  }
  canvas.setPointerCapture?.(event.pointerId)
}

function onCanvasPointerMove(event: PointerEvent): void {
  const canvas = previewCanvas.value
  if (!canvas) return
  if (canvasDragState) {
    const scaleToCanvasX = canvas.width / Math.max(1, canvasDragState.canvasRectW)
    const scaleToCanvasY = canvas.height / Math.max(1, canvasDragState.canvasRectH)
    const deltaCanvasX = (event.clientX - canvasDragState.startClientX) * scaleToCanvasX
    const deltaCanvasY = (event.clientY - canvasDragState.startClientY) * scaleToCanvasY
    const override = slotOverrides[canvasDragState.slotId] ?? defaultSlotOverride()
    override.dx = Math.max(-0.6, Math.min(0.6, canvasDragState.startDx + deltaCanvasX / canvasDragState.slotPixelW))
    override.dy = Math.max(-0.6, Math.min(0.6, canvasDragState.startDy + deltaCanvasY / canvasDragState.slotPixelH))
    slotOverrides[canvasDragState.slotId] = override
    scheduleRender()
    return
  }

  const pt = canvasPointFromEvent(event)
  if (!pt) return
  const slot = hitTestFacePackSlot(
    pt.x,
    pt.y,
    canvas.width,
    canvas.height,
    pack,
    activePaper.value,
    numberingEnabled.value,
  )
  hoveredSlotId.value = slot?.id ?? null
}

function onCanvasPointerUp(event: PointerEvent): void {
  if (canvasDragState) {
    previewCanvas.value?.releasePointerCapture?.(event.pointerId)
    canvasDragState = null
  }
}

function onCanvasWheel(event: WheelEvent): void {
  const slot = selectedSlot.value
  if (!slot || slot.kind === 'decor') return
  const canvas = previewCanvas.value
  const pt = canvasPointFromEvent(event)
  if (!canvas || !pt) return
  const hit = hitTestFacePackSlot(
    pt.x,
    pt.y,
    canvas.width,
    canvas.height,
    pack,
    activePaper.value,
    numberingEnabled.value,
  )
  if (hit && hit.id !== slot.id && hit.kind !== 'decor') {
    selectedSlotId.value = hit.id
  }
  const activeId = selectedSlotId.value
  if (!activeId) return
  const active = pack.slots.find((item) => item.id === activeId)
  if (!active || active.kind === 'decor') return
  event.preventDefault()
  const override = slotOverrides[activeId] ?? defaultSlotOverride()
  const factor = event.deltaY < 0 ? 1.04 : 0.96
  override.scale = Math.max(0.55, Math.min(1.9, Number((override.scale * factor).toFixed(3))))
  slotOverrides[activeId] = override
  scheduleRender()
}

function onPageDragOver(event: DragEvent): void {
  if (!event.dataTransfer?.types?.includes('Files')) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  pageDragActive.value = true
}

function onPageDragLeave(event: DragEvent): void {
  const current = event.currentTarget as HTMLElement | null
  const related = event.relatedTarget as Node | null
  if (current && related && current.contains(related)) return
  pageDragActive.value = false
  sidebarDropHover.value = false
  draggingDropSlotId.value = null
}

async function onPageDrop(event: DragEvent): Promise<void> {
  event.preventDefault()
  pageDragActive.value = false
  sidebarDropHover.value = false
  draggingDropSlotId.value = null
  const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
    ['image/png', 'image/jpeg', 'image/webp'].includes(f.type),
  )
  if (!files.length) {
    if (event.dataTransfer?.files?.length) {
      errorMessage.value = '请拖入 PNG、JPG 或 WebP 格式的照片。'
    }
    return
  }
  if (files.length > 1) {
    await applyBatchFiles(files)
  } else {
    await applyPrimaryFile(files[0]!)
  }
}

async function onSidebarDrop(event: DragEvent): Promise<void> {
  event.preventDefault()
  event.stopPropagation()
  pageDragActive.value = false
  sidebarDropHover.value = false
  draggingDropSlotId.value = null
  const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
    ['image/png', 'image/jpeg', 'image/webp'].includes(f.type),
  )
  if (!files.length) {
    if (event.dataTransfer?.files?.length) {
      errorMessage.value = '请拖入 PNG、JPG 或 WebP 格式的照片。'
    }
    return
  }
  if (files.length > 1) {
    await applyBatchFiles(files)
  } else {
    await applyPrimaryFile(files[0]!)
  }
}

function onCanvasDragOver(event: DragEvent): void {
  if (!event.dataTransfer?.types?.includes('Files')) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  pageDragActive.value = true
  // Only highlight individual slot drop target when a primary photo is ALREADY loaded;
  // when empty, dropping anywhere on the canvas sets the primary photo for all 11 slots!
  if (!primaryEntry.value) {
    draggingDropSlotId.value = null
    return
  }
  const canvas = previewCanvas.value
  const pt = canvasPointFromEvent(event)
  if (!canvas || !pt) return
  const slot = hitTestFacePackSlot(
    pt.x,
    pt.y,
    canvas.width,
    canvas.height,
    pack,
    activePaper.value,
    numberingEnabled.value,
  )
  draggingDropSlotId.value = slot && slot.kind !== 'decor' ? slot.id : null
}

function onCanvasDragLeave(): void {
  draggingDropSlotId.value = null
}

async function onCanvasDrop(event: DragEvent): Promise<void> {
  event.preventDefault()
  event.stopPropagation()
  const targetSlotId = draggingDropSlotId.value
  pageDragActive.value = false
  sidebarDropHover.value = false
  draggingDropSlotId.value = null
  const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
    ['image/png', 'image/jpeg', 'image/webp'].includes(f.type),
  )
  if (!files.length) {
    if (event.dataTransfer?.files?.length) {
      errorMessage.value = '请拖入 PNG、JPG 或 WebP 格式的照片。'
    }
    return
  }
  if (files.length > 1) {
    await applyBatchFiles(files)
    return
  }
  const file = files[0]!
  // First photo dropped onto canvas always fills all 11 slots as primary photo;
  // subsequent single-file drops onto a specific face slot replace only that slot.
  if (primaryEntry.value && targetSlotId) {
    await setSlotCustomPhoto(targetSlotId, file)
  } else {
    await applyPrimaryFile(file)
  }
}

// ---- Reset Helpers ----
function resetPrimaryAnchor(): void {
  const entry = primaryEntry.value
  if (!entry) return
  const base = entry.initialAnchor ?? defaultFaceAnchor()
  entry.anchor = { ...base }
  statusMessage.value = '已恢复主图自动识别的五官红框与角度。'
  scheduleRender()
}

function resetGlobalAdjust(): void {
  Object.assign(globalAdjust, defaultGlobalFaceAdjust())
  lightingStrength.value = DEFAULT_PORTRAIT_LIGHTING
  blushStrength.value = 30
  innerShadowEnabled.value = true
  cheekStickersEnabled.value = true
  statusMessage.value = '已恢复全局缩放、位置、默认补光与嫩粉腮红。'
  scheduleRender()
}

function resetSelectedSlotOverride(): void {
  if (!selectedSlotId.value) return
  slotOverrides[selectedSlotId.value] = defaultSlotOverride()
  statusMessage.value = '已复位当前选中头套的位置与缩放。'
  scheduleRender()
}

function resetAllOverrides(): void {
  // 1. Restore primary photo anchor (both original & cutout) back to initial auto-detected anchor
  if (primaryOriginalEntry.value?.initialAnchor) {
    primaryOriginalEntry.value.anchor = { ...primaryOriginalEntry.value.initialAnchor }
  }
  if (primaryCutoutEntry.value?.initialAnchor) {
    primaryCutoutEntry.value.anchor = { ...primaryCutoutEntry.value.initialAnchor }
  }
  // 2. Restore global sliders & toggles
  Object.assign(globalAdjust, defaultGlobalFaceAdjust())
  lightingStrength.value = DEFAULT_PORTRAIT_LIGHTING
  blushStrength.value = 30
  innerShadowEnabled.value = true
  cheekStickersEnabled.value = true
  watermarkEnabled.value = false
  // 3. Clear all per-slot position/scale/rotation overrides AND per-slot photo overrides
  for (const slot of pack.slots) {
    slotOverrides[slot.id] = defaultSlotOverride()
    delete slotEntries[slot.id]
  }
  selectedSlotId.value = null
  errorMessage.value = ''
  statusMessage.value = '已全部复位：五官红框、全局参数、单格微调与独立换图均已恢复初始状态。'
  scheduleRender()
}

async function clearAllPhotosAndReset(): Promise<void> {
  releaseUrl(primaryOriginalEntry.value?.photo.url)
  releaseUrl(primaryCutoutEntry.value?.photo.url)
  primaryFile.value = null
  primaryOriginalEntry.value = null
  primaryCutoutEntry.value = null
  useCutoutPrimary.value = false

  for (const slot of pack.slots) {
    delete slotEntries[slot.id]
    slotOverrides[slot.id] = defaultSlotOverride()
    if (customAssetUrls[slot.id]) {
      const prevUrl = customAssetUrls[slot.id]
      delete customAssetUrls[slot.id]
      clearCustomSlotAssetCache(slot.id)
      slotAssets[slot.id] = await resolveSlotAsset(slot)
      releaseUrl(prevUrl)
    }
  }
  Object.assign(globalAdjust, defaultGlobalFaceAdjust())
  lightingStrength.value = DEFAULT_PORTRAIT_LIGHTING
  blushStrength.value = 30
  innerShadowEnabled.value = true
  cheekStickersEnabled.value = true
  watermarkEnabled.value = false
  selectedSlotId.value = null
  errorMessage.value = ''
  statusMessage.value = '已清空照片并恢复全部初始设置，可直接拖入新照片。'
  scheduleRender()
}

// ---- Export High-Res Transparent PNG ----
async function handleExport(): Promise<void> {
  if (exporting.value) return
  if (!primaryEntry.value && customPhotoSlotCount.value === 0) {
    errorMessage.value = '请先上传至少一张宝宝正面照，再导出成品图。'
    return
  }
  errorMessage.value = ''
  exporting.value = true
  exportProgress.value = '正在高清合成…'
  try {
    const blob = await exportFacePackPng({
      pack,
      paper: activePaper.value,
      dpi: dpi.value,
      primaryEntry: primaryEntry.value,
      slotEntries,
      slotAssets,
      globalAdjust,
      slotOverrides,
      lightingStrength: lightingStrength.value,
      blushStrength: blushStrength.value,
      innerShadowEnabled: innerShadowEnabled.value,
      cheekStickersEnabled: cheekStickersEnabled.value,
      numberingEnabled: numberingEnabled.value,
      footerText: composedFooter.value,
      onProgress: (done, total) => {
        exportProgress.value = `分块导出中 ${Math.round((done / Math.max(1, total)) * 100)}%`
      },
    })
    const url = URL.createObjectURL(blob)
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    const filename = `${composedFooter.value || `萌娃头套-${stamp}`}-${dpi.value}dpi.png`
    downloadBlob(url, filename)
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    statusMessage.value = `导出成功：${outputPixels.value.width}×${outputPixels.value.height} px (${dpi.value} DPI 透明 PNG)。`
  } catch (cause) {
    errorMessage.value = cause instanceof Error ? cause.message : '高清导出失败，请重试。'
  } finally {
    exporting.value = false
    exportProgress.value = ''
  }
}

// ---- Lifecycle ----
onMounted(async () => {
  checkingAccess.value = true
  try {
    unlocked.value = await hasHeartStarAccess()
    if (unlocked.value) {
      await loadPackAssets()
      await nextTick()
      scheduleRender()
    }
  } catch (cause) {
    authError.value = cause instanceof Error ? cause.message : '访问验证失败，请重试。'
  } finally {
    checkingAccess.value = false
  }
})

onBeforeUnmount(() => {
  stopAnchorDrag()
  for (const url of managedObjectUrls) {
    URL.revokeObjectURL(url)
  }
  managedObjectUrls.clear()
})

const kindLabelMap: Record<FacePackSlot['kind'], string> = {
  'full-hood': '全包头套',
  'open-hood': '半包露下巴',
  'hat-beard': '帽 + 胡子',
  'top-hat': '顶帽露下巴',
  decor: '纯装饰位',
}
</script>

<template>
  <!-- Checking session -->
  <section v-if="checkingAccess" class="flex w-full flex-1 items-center justify-center px-4 py-12">
    <p class="text-sm text-slate-500" role="status">正在验证访问记录…</p>
  </section>

  <!-- Password Gate -->
  <section v-else-if="!unlocked" class="flex w-full flex-1 items-center justify-center px-4 py-12">
    <div class="w-full max-w-md rounded-3xl border border-rose-100 bg-white p-6 shadow-sm sm:p-9">
      <span class="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-100 text-2xl" aria-hidden="true">🎅</span>
      <h1 class="mt-5 text-2xl font-bold text-slate-900">萌娃头套 · 一键套脸排版</h1>
      <p class="mt-3 text-sm leading-7 text-slate-600">
        上传 1 张萌娃照片，自动同步套入 11 款圣诞头套并排版为 4×3 高清透明贴纸；支持单格单独换表情、AI 抠人头与 300/600 DPI 导出。
      </p>
      <form class="mt-6" @submit.prevent="unlock">
        <label for="face-pack-password" class="text-sm font-semibold text-slate-700">访问密码</label>
        <input
          id="face-pack-password"
          v-model="password"
          type="password"
          required
          autocomplete="current-password"
          placeholder="请输入门店工具密码"
          :aria-invalid="!!authError"
          aria-describedby="face-pack-access-feedback"
          class="mt-2 min-h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-4 text-base outline-none focus:border-rose-400 focus:ring-2 focus:ring-rose-100"
          @input="authError = ''"
        />
        <p id="face-pack-access-feedback" class="mt-2 min-h-5 text-xs text-rose-600" role="status">{{ authError }}</p>
        <button type="submit" class="mt-3 min-h-12 w-full rounded-xl bg-rose-600 px-4 text-sm font-bold text-white hover:bg-rose-700">
          解锁使用
        </button>
      </form>
      <p class="mt-5 text-xs leading-6 text-slate-500">
        与「爱心星星排版」共用门店访问密码，解锁一次自动记住 30 天。默认在浏览器本地合成，仅主动点击 AI 抠图时才上传原图。
      </p>
    </div>
  </section>

  <!-- Main Face-Pack Studio -->
  <section
    v-else
    class="relative flex min-h-0 w-full min-w-0 flex-1 flex-col bg-slate-100 lg:flex-row lg:overflow-hidden"
    @dragover="onPageDragOver"
    @dragleave="onPageDragLeave"
    @drop="onPageDrop"
  >
    <!-- Global Drag-and-Drop Hint Banner -->
    <div
      v-if="pageDragActive"
      class="pointer-events-none fixed inset-x-0 top-16 z-50 mx-auto w-fit rounded-full bg-rose-600 px-5 py-2 text-xs font-bold text-white shadow-lg ring-4 ring-rose-200/80"
    >
      {{
        draggingDropSlotId
          ? '松手单独替换当前指向的头套表情（拖到左侧面板可换主图）'
          : '松手直接导入主图（一次拖入多张可批量循环填满 11 格）'
      }}
    </div>
    <!-- Left Control Sidebar -->
    <aside class="flex w-full shrink-0 flex-col gap-3 overflow-y-auto border-b border-slate-200 bg-white p-4 lg:w-[372px] lg:border-b-0 lg:border-r">
      <div class="flex items-start justify-between gap-2">
        <div>
          <h1 class="text-base font-bold text-slate-900">🎅 {{ pack.name }}</h1>
          <p class="mt-0.5 text-xs text-slate-500">1 张脸一键套 {{ faceSlotCount }} 个头套 · 单格可独立换脸微调</p>
        </div>
        <span
          class="shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold"
          :class="officialAssetCount === pack.slots.length ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'"
        >
          {{
            customAssetCount > 0
              ? `已替换 ${customAssetCount} 格素材`
              : officialAssetCount === pack.slots.length
                ? '✓ 正式模板已加载'
                : `已加载 ${officialAssetCount}/${pack.slots.length} 素材`
          }}
        </span>
      </div>

      <!-- Status & Errors -->
      <p v-if="errorMessage" class="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700" role="alert">
        {{ errorMessage }}
      </p>
      <p v-else-if="statusMessage" class="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-800" role="status">
        {{ statusMessage }}
      </p>

      <!-- Step 1: Primary Photo & 1-Box-Controls-All Anchor -->
      <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-xs font-bold text-slate-800">1. 上传人脸照片 &amp; 五官校准</h2>
          <button
            v-if="customPhotoSlotCount > 0"
            type="button"
            class="text-[11px] font-semibold text-sky-700 hover:underline"
            @click="clearAllCustomPhotos"
          >
            恢复全套用主图
          </button>
        </div>

        <input ref="primaryInput" type="file" accept="image/png,image/jpeg,image/webp" class="hidden" @change="onPrimaryFileChange" />
        <input ref="batchInput" type="file" accept="image/png,image/jpeg,image/webp" multiple class="hidden" @change="onBatchFilesChange" />
        <input ref="slotPhotoInput" type="file" accept="image/png,image/jpeg,image/webp" class="hidden" @change="onSlotPhotoChange" />
        <input ref="slotAssetInput" type="file" accept="image/png,image/webp" class="hidden" @change="onSlotAssetChange" />

        <!-- Direct Drag-and-Drop Zone -->
        <div
          role="button"
          tabindex="0"
          class="mt-2.5 flex min-h-[72px] cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-3 py-2.5 text-center transition"
          :class="
            sidebarDropHover
              ? 'border-rose-500 bg-rose-50 text-rose-700'
              : 'border-rose-300 bg-white text-slate-700 hover:border-rose-500 hover:bg-rose-50/50'
          "
          @click="primaryInput?.click()"
          @keydown.enter.prevent="primaryInput?.click()"
          @keydown.space.prevent="primaryInput?.click()"
          @dragover.prevent="sidebarDropHover = true"
          @dragleave="sidebarDropHover = false"
          @drop="onSidebarDrop"
        >
          <span class="text-xs font-bold text-rose-600">
            {{ primaryEntry ? '点击更换主图 · 或直接将照片拖入此处' : '点击选择 · 或直接将宝宝照片拖入页面任意位置' }}
          </span>
          <span class="mt-0.5 text-[11px] text-slate-500">支持 PNG / JPG / WebP；一次拖入多张自动批量循环填图</span>
        </div>

        <div class="mt-2 grid grid-cols-2 gap-2">
          <button
            type="button"
            class="min-h-9 rounded-xl bg-rose-600 px-3 text-xs font-bold text-white shadow-sm hover:bg-rose-700"
            @click="primaryInput?.click()"
          >
            {{ primaryEntry ? '更换主图人脸' : '上传主图人脸' }}
          </button>
          <button
            type="button"
            class="min-h-9 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            @click="batchInput?.click()"
          >
            批量导入多表情
          </button>
        </div>

        <!-- AI Cutout Action -->
        <div v-if="primaryOriginalEntry" class="mt-2 flex items-center gap-2">
          <button
            type="button"
            :disabled="cutoutBusy"
            class="min-h-9 flex-1 rounded-xl border px-3 text-xs font-semibold transition"
            :class="
              useCutoutPrimary
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                : 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
            "
            @click="runPrimaryCutout"
          >
            <template v-if="cutoutBusy">正在 AI 抠人头去底…</template>
            <template v-else-if="primaryCutoutEntry">
              {{ useCutoutPrimary ? '✓ 已启用 AI 抠图（点击切回原图）' : '切回 AI 抠图去底效果' }}
            </template>
            <template v-else>✨ AI 一键抠人头去底（顶帽款更自然）</template>
          </button>
        </div>

        <!-- Primary Face Anchor Calibrator -->
        <div v-if="primaryEntry" class="mt-3">
          <div class="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-600">
            <span>拖动红框对齐脸部，11 个头套同步对齐</span>
            <div class="flex shrink-0 items-center gap-2">
              <span class="font-mono text-[10px] text-slate-400">
                {{ Math.round(currentAnchor().cx * 100) }}%, {{ Math.round(currentAnchor().cy * 100) }}%
              </span>
              <button
                type="button"
                class="font-semibold text-rose-600 hover:underline"
                @click="resetPrimaryAnchor"
              >
                复位红框
              </button>
            </div>
          </div>
          <div
            ref="calibratorBox"
            class="relative mx-auto overflow-hidden rounded-xl border border-slate-300 bg-slate-900 select-none"
            :style="{ aspectRatio: `${primaryEntry.photo.width} / ${primaryEntry.photo.height}`, maxHeight: '210px' }"
          >
            <img
              :src="primaryEntry.photo.url"
              alt="主图人脸预览"
              draggable="false"
              class="block h-full w-full object-contain pointer-events-none"
            />
            <!-- Interactive Face Anchor Ellipse/Frame -->
            <div
              class="absolute cursor-move rounded-full border-2 border-rose-500 bg-rose-400/15 shadow-[0_0_0_9999px_rgba(15,23,42,0.35)]"
              :style="{
                left: `${(currentAnchor().cx - currentAnchor().radiusX) * 100}%`,
                top: `${(currentAnchor().cy - currentAnchor().radiusY) * 100}%`,
                width: `${currentAnchor().radiusX * 200}%`,
                height: `${currentAnchor().radiusY * 200}%`,
              }"
              @pointerdown="startAnchorDrag('move', $event)"
            >
              <!-- Eye-level crosshair guide -->
              <div class="pointer-events-none absolute inset-x-2 top-[44%] h-px bg-rose-300/80" />
              <div class="pointer-events-none absolute inset-y-2 left-1/2 w-px bg-rose-300/80" />
              <!-- Bottom-right resize handle -->
              <button
                type="button"
                aria-label="调整人脸框大小"
                class="absolute -bottom-2 -right-2 h-4 w-4 cursor-nwse-resize rounded-full border-2 border-white bg-rose-600 shadow"
                @pointerdown="startAnchorDrag('resize', $event)"
              />
            </div>
          </div>

          <label class="mt-2.5 block">
            <span class="flex items-center justify-between text-[11px] text-slate-600">
              <span>原图歪头修正</span>
              <span class="font-mono text-slate-700">{{ currentAnchor().angleDeg.toFixed(0) }}°</span>
            </span>
            <input
              type="range"
              min="-25"
              max="25"
              step="1"
              :value="currentAnchor().angleDeg"
              class="mt-1 w-full accent-rose-600"
              @input="setPrimaryAnchorAngle"
            />
          </label>
        </div>
        <p v-else class="mt-2.5 text-[11px] leading-5 text-slate-500">
          提示：也可以直接把宝宝照片拖到右侧画布的任意头套上。
        </p>
      </div>

      <!-- Step 2: Global Adjustments & Portrait Lighting -->
      <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
        <div class="flex items-center justify-between">
          <h2 class="text-xs font-bold text-slate-800">2. 全局缩放、位置与补光</h2>
          <button type="button" class="text-[11px] font-semibold text-slate-500 hover:text-slate-800" @click="resetGlobalAdjust">
            恢复默认
          </button>
        </div>

        <div class="mt-2.5 space-y-2.5">
          <label class="block">
            <span class="flex items-center justify-between text-[11px] text-slate-600">
              <span>全局人脸大小</span>
              <span class="font-mono text-slate-800">{{ Math.round(globalAdjust.scale * 100) }}%</span>
            </span>
            <input v-model.number="globalAdjust.scale" type="range" min="0.6" max="1.8" step="0.02" class="mt-1 w-full accent-rose-600" />
          </label>

          <div class="grid grid-cols-2 gap-2.5">
            <label class="block">
              <span class="flex items-center justify-between text-[11px] text-slate-600">
                <span>全局左右</span>
                <span class="font-mono text-slate-800">{{ Math.round(globalAdjust.dx * 100) }}%</span>
              </span>
              <input v-model.number="globalAdjust.dx" type="range" min="-0.4" max="0.4" step="0.01" class="mt-1 w-full accent-rose-600" />
            </label>
            <label class="block">
              <span class="flex items-center justify-between text-[11px] text-slate-600">
                <span>全局上下</span>
                <span class="font-mono text-slate-800">{{ Math.round(globalAdjust.dy * 100) }}%</span>
              </span>
              <input v-model.number="globalAdjust.dy" type="range" min="-0.4" max="0.4" step="0.01" class="mt-1 w-full accent-rose-600" />
            </label>
          </div>

          <div class="grid grid-cols-2 gap-2.5">
            <label class="block">
              <span class="flex items-center justify-between text-[11px] text-slate-600">
                <span>自然补光</span>
                <span class="font-mono text-slate-800">{{ lightingStrength }}%</span>
              </span>
              <input v-model.number="lightingStrength" type="range" min="0" max="200" step="5" class="mt-1 w-full accent-amber-500" />
            </label>
            <label class="block">
              <span class="flex items-center justify-between text-[11px] text-slate-600">
                <span>嫩粉腮红</span>
                <span class="font-mono text-slate-800">{{ blushStrength }}%</span>
              </span>
              <input v-model.number="blushStrength" type="range" min="0" max="100" step="5" class="mt-1 w-full accent-pink-500" />
            </label>
          </div>

          <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5 text-xs text-slate-700">
            <label class="inline-flex cursor-pointer items-center gap-1.5">
              <input v-model="innerShadowEnabled" type="checkbox" class="rounded accent-rose-600" />
              <span>帽檐立体投影</span>
            </label>
            <label class="inline-flex cursor-pointer items-center gap-1.5">
              <input v-model="cheekStickersEnabled" type="checkbox" class="rounded accent-rose-600" />
              <span>脸颊雪花贴</span>
            </label>
            <label class="inline-flex cursor-pointer items-center gap-1.5">
              <input v-model="watermarkEnabled" type="checkbox" class="rounded accent-rose-600" />
              <span>预览防盗水印</span>
            </label>
          </div>
        </div>
      </div>

      <!-- Step 3: Selected Slot Fine-Tuning & Custom Photo / PNG Replacement -->
      <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-xs font-bold text-slate-800">3. 单个头套精调</h2>
          <select
            v-model="selectedSlotId"
            aria-label="选择头套槽位"
            class="max-w-[185px] rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
          >
            <option :value="null">点击画布选择头套…</option>
            <option v-for="slot in pack.slots" :key="slot.id" :value="slot.id">
              R{{ slot.row }}C{{ slot.col }} · {{ slot.label }}
            </option>
          </select>
        </div>

        <template v-if="selectedSlot">
          <div class="mt-2 flex items-center justify-between gap-2 text-[11px]">
            <span class="rounded-md bg-slate-200/80 px-2 py-0.5 font-semibold text-slate-700">
              {{ kindLabelMap[selectedSlot.kind] }}
            </span>
            <span v-if="slotEntries[selectedSlot.id]" class="rounded-md bg-sky-100 px-2 py-0.5 font-semibold text-sky-700">
              独立表情照
            </span>
          </div>
          <p v-if="selectedSlot.note" class="mt-1.5 text-[11px] leading-4 text-slate-500">{{ selectedSlot.note }}</p>

          <template v-if="selectedSlot.kind !== 'decor'">
            <div class="mt-2.5 space-y-2">
              <label class="block">
                <span class="flex items-center justify-between text-[11px] text-slate-600">
                  <span>此格缩放</span>
                  <span class="font-mono text-slate-800">{{ Math.round(selectedSlotOverride.scale * 100) }}%</span>
                </span>
                <input v-model.number="selectedSlotOverride.scale" type="range" min="0.55" max="1.9" step="0.02" class="mt-1 w-full accent-sky-600" />
              </label>

              <div class="grid grid-cols-2 gap-2">
                <label class="block">
                  <span class="flex items-center justify-between text-[11px] text-slate-600">
                    <span>此格左右</span>
                    <span class="font-mono text-slate-800">{{ Math.round(selectedSlotOverride.dx * 100) }}%</span>
                  </span>
                  <input v-model.number="selectedSlotOverride.dx" type="range" min="-0.6" max="0.6" step="0.01" class="mt-1 w-full accent-sky-600" />
                </label>
                <label class="block">
                  <span class="flex items-center justify-between text-[11px] text-slate-600">
                    <span>此格上下</span>
                    <span class="font-mono text-slate-800">{{ Math.round(selectedSlotOverride.dy * 100) }}%</span>
                  </span>
                  <input v-model.number="selectedSlotOverride.dy" type="range" min="-0.6" max="0.6" step="0.01" class="mt-1 w-full accent-sky-600" />
                </label>
              </div>

              <label class="block">
                <span class="flex items-center justify-between text-[11px] text-slate-600">
                  <span>此格附加旋转（默认 {{ selectedSlot.headTiltDeg }}°）</span>
                  <span class="font-mono text-slate-800">{{ selectedSlotOverride.rotationDeg }}°</span>
                </span>
                <input v-model.number="selectedSlotOverride.rotationDeg" type="range" min="-30" max="30" step="1" class="mt-1 w-full accent-sky-600" />
              </label>
            </div>

            <div class="mt-2.5 flex flex-wrap gap-1.5">
              <button
                type="button"
                class="min-h-8 flex-1 rounded-lg border border-sky-300 bg-sky-50 px-2.5 text-[11px] font-semibold text-sky-800 hover:bg-sky-100"
                @click="slotPhotoInput?.click()"
              >
                单独换这张照片
              </button>
              <button
                v-if="slotEntries[selectedSlot.id]"
                type="button"
                class="min-h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                @click="clearSlotCustomPhoto(selectedSlot.id)"
              >
                跟随主图
              </button>
              <button
                type="button"
                class="min-h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                @click="resetSelectedSlotOverride"
              >
                复位
              </button>
            </div>
          </template>

          <!-- Local PNG Asset Replacement Test Button -->
          <div class="mt-2.5 flex items-center gap-1.5 border-t border-slate-200 pt-2.5">
            <button
              type="button"
              class="min-h-8 flex-1 rounded-lg border border-dashed border-slate-400 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:border-rose-400 hover:text-rose-700"
              @click="slotAssetInput?.click()"
            >
              测试替换该头套透明 PNG
            </button>
            <button
              v-if="customAssetUrls[selectedSlot.id]"
              type="button"
              class="min-h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] text-slate-600 hover:bg-slate-50"
              @click="resetSlotAsset(selectedSlot)"
            >
              还原
            </button>
          </div>
        </template>
      </div>

      <!-- Step 4: Paper Size, Footer Numbering & High-Res Export -->
      <div class="rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
        <h2 class="text-xs font-bold text-slate-800">4. 尺寸、编号与高清导出</h2>

        <div class="mt-2.5 grid grid-cols-2 gap-2">
          <label class="block">
            <span class="text-[11px] text-slate-600">纸张预设</span>
            <select v-model="paperPreset" class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800">
              <option value="A5">A5 竖版 (144×210mm)</option>
              <option value="A4">A4 竖版 (210×293mm)</option>
              <option value="A6">A6 竖版 (105×144mm)</option>
              <option value="custom">自定义毫米</option>
            </select>
          </label>
          <label class="block">
            <span class="text-[11px] text-slate-600">打印 DPI</span>
            <select v-model.number="dpi" class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800">
              <option :value="300">300 DPI（标准打印）</option>
              <option :value="600">600 DPI（超清输出）</option>
            </select>
          </label>
        </div>

        <div v-if="paperPreset === 'custom'" class="mt-2 grid grid-cols-2 gap-2">
          <label class="block">
            <span class="text-[11px] text-slate-600">宽 (mm)</span>
            <input v-model.number="customWidthMm" type="number" min="50" max="420" class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
          </label>
          <label class="block">
            <span class="text-[11px] text-slate-600">高 (mm)</span>
            <input v-model.number="customHeightMm" type="number" min="50" max="420" class="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
          </label>
        </div>

        <p class="mt-2 text-[11px] text-slate-500">
          输出尺寸：<span class="font-mono font-semibold text-slate-700">{{ outputPaper.widthMm }}×{{ outputPaper.heightMm }} mm</span>
          （<span class="font-mono">{{ outputPixels.width }}×{{ outputPixels.height }} px</span>）
        </p>

        <!-- Footer numbering -->
        <div class="mt-2.5 border-t border-slate-200 pt-2.5">
          <label class="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-slate-700">
            <input v-model="numberingEnabled" type="checkbox" class="rounded accent-rose-600" />
            <span>底部加 3mm 订单编号条</span>
          </label>
          <div v-if="numberingEnabled" class="mt-2 space-y-2">
            <div class="flex gap-1.5">
              <select v-model="footerPrefix" class="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs">
                <option v-for="prefix in FOOTER_PREFIXES" :key="prefix" :value="prefix">{{ prefix }}</option>
              </select>
              <input
                v-model="footerNumber"
                type="text"
                placeholder="输入订单后四位，如 0125"
                class="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
              />
            </div>
            <div class="grid grid-cols-2 gap-1.5">
              <input v-model="sheetTotal" type="number" min="1" max="999" placeholder="共几张（可选）" class="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
              <input v-model="sheetIndex" type="number" min="1" max="999" placeholder="第几张（可选）" class="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
            </div>
            <p v-if="composedFooter" class="truncate rounded-md bg-white px-2 py-1 font-mono text-[11px] text-slate-600">
              {{ composedFooter }}
            </p>
          </div>
        </div>

        <button
          type="button"
          :disabled="exporting"
          class="mt-3 min-h-11 w-full rounded-xl bg-slate-900 px-4 text-sm font-bold text-white shadow hover:bg-slate-800 disabled:opacity-60"
          @click="handleExport"
        >
          {{ exporting ? exportProgress || '导出中…' : '⬇ 导出高清透明 PNG' }}
        </button>
      </div>
    </aside>

    <!-- Right Interactive Canvas Stage -->
    <div class="flex min-h-[520px] min-w-0 flex-1 flex-col overflow-hidden">
      <div class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5 text-xs">
        <div class="flex flex-wrap items-center gap-2 text-slate-600">
          <span class="font-semibold text-slate-800">画布操作：</span>
          <span>点击选头套</span>
          <span>·</span>
          <span>拖动移人脸</span>
          <span>·</span>
          <span>滚轮调大小</span>
          <span>·</span>
          <span>拖入图片单独换脸</span>
        </div>
        <div class="flex items-center gap-1.5">
          <div class="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
            <button
              type="button"
              class="rounded-md px-2 py-1 font-semibold"
              :class="previewBackdrop === 'dark' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'"
              @click="previewBackdrop = 'dark'"
            >
              纯黑底
            </button>
            <button
              type="button"
              class="rounded-md px-2 py-1 font-semibold"
              :class="previewBackdrop === 'checker' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'"
              @click="previewBackdrop = 'checker'"
            >
              透明格
            </button>
            <button
              type="button"
              class="rounded-md px-2 py-1 font-semibold"
              :class="previewBackdrop === 'white' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'"
              @click="previewBackdrop = 'white'"
            >
              纯白底
            </button>
          </div>
          <button
            type="button"
            class="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 hover:bg-rose-100"
            @click="resetAllOverrides"
          >
            ↺ 全部复位
          </button>
          <button
            v-if="primaryEntry || customPhotoSlotCount > 0 || customAssetCount > 0"
            type="button"
            class="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
            @click="clearAllPhotosAndReset"
          >
            清空照片
          </button>
        </div>
      </div>

      <div class="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-slate-200/70 p-4 sm:p-6">
        <div
          class="relative flex items-center justify-center rounded-2xl p-2 shadow-xl ring-1 ring-slate-900/10"
          :class="{
            'bg-black': previewBackdrop === 'dark',
            'checker-backdrop': previewBackdrop === 'checker',
            'bg-white': previewBackdrop === 'white',
          }"
        >
          <canvas
            ref="previewCanvas"
            class="block max-h-[calc(100dvh-165px)] max-w-full cursor-grab touch-none rounded-xl active:cursor-grabbing"
            @pointerdown="onCanvasPointerDown"
            @pointermove="onCanvasPointerMove"
            @pointerup="onCanvasPointerUp"
            @pointercancel="onCanvasPointerUp"
            @pointerleave="hoveredSlotId = null"
            @wheel="onCanvasWheel"
            @dragover="onCanvasDragOver"
            @dragleave="onCanvasDragLeave"
            @drop="onCanvasDrop"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.checker-backdrop {
  background-color: #f8fafc;
  background-image:
    linear-gradient(45deg, #e2e8f0 25%, transparent 25%),
    linear-gradient(-45deg, #e2e8f0 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #e2e8f0 75%),
    linear-gradient(-45deg, transparent 75%, #e2e8f0 75%);
  background-size: 20px 20px;
  background-position: 0 0, 0 10px, 10px -10px, -10px 0;
}
</style>
