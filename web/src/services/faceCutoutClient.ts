import type { LocalImage } from './studioImage'

interface CutoutApiResponse {
  code?: number
  message?: string
  data?: {
    id: string
    mime: string
    size: number
    width: number
    height: number
    cached?: boolean
  }
}

/**
 * Calls the backend AI cutout service (`POST /api/v1/photos/cutout`) using the active
 * store tool session cookie, then loads the resulting transparent PNG asset as a LocalImage.
 */
export async function requestFaceCutout(file: File): Promise<LocalImage> {
  const form = new FormData()
  form.append('file', file, file.name || 'face.png')

  let response: Response
  let payload: CutoutApiResponse
  try {
    response = await fetch('/api/v1/photos/cutout', {
      method: 'POST',
      credentials: 'same-origin',
      body: form,
      signal: AbortSignal.timeout(45000),
    })
    payload = (await response.json()) as CutoutApiResponse
  } catch {
    throw new Error('AI 抠图服务暂不可用，请检查后端网络或稍后重试。')
  }

  if (!response.ok || payload.code !== 0 || !payload.data?.id) {
    if (response.status === 401) throw new Error('访问记录已失效，请刷新页面重新输入工具密码。')
    if (response.status === 413) throw new Error('图片体积过大，请换用 10MB 以内的照片。')
    if (response.status === 429) throw new Error('抠图请求过于频繁，请稍等几秒再试。')
    if (response.status === 503) throw new Error(payload.message || '当前门店未启用 AI 抠图服务，可直接使用圆脸蒙版或上传已抠好透明图。')
    throw new Error(payload.message || 'AI 抠图失败，请稍后重试。')
  }

  const assetResponse = await fetch(`/api/v1/assets/${encodeURIComponent(payload.data.id)}`, {
    method: 'GET',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(30000),
  })
  if (!assetResponse.ok) {
    throw new Error('抠图结果下载失败，请重试。')
  }
  const blob = await assetResponse.blob()
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('抠图结果无法解码。'))
      image.src = url
    })
    if (typeof image.decode === 'function') await image.decode()
    const id = `cutout-${payload.data.id}`
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'face'
    return {
      id,
      name: `${baseName}-cutout.png`,
      url,
      image,
      width: image.naturalWidth,
      height: image.naturalHeight,
    }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

const transparencyCache = new WeakMap<HTMLImageElement | HTMLCanvasElement, boolean>()

/**
 * Checks whether an image has a meaningful transparent background (>= 8% transparent pixels).
 * Used so `top-hat` slots keep natural baby chin edges for AI-cutout / transparent PNG photos.
 */
export function imageHasTransparentBackground(source: HTMLImageElement | HTMLCanvasElement): boolean {
  const cached = transparencyCache.get(source)
  if (cached !== undefined) return cached
  if (typeof document === 'undefined') return false

  const srcW = source instanceof HTMLImageElement ? source.naturalWidth : source.width
  const srcH = source instanceof HTMLImageElement ? source.naturalHeight : source.height
  if (srcW < 2 || srcH < 2) return false

  const w = Math.min(64, srcW)
  const h = Math.min(64, srcH)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return false

  let result = false
  try {
    ctx.drawImage(source, 0, 0, w, h)
    const data = ctx.getImageData(0, 0, w, h).data
    let transparent = 0
    const total = w * h
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! < 24) transparent++
    }
    result = transparent / total >= 0.08
  } catch {
    result = false
  } finally {
    canvas.width = 0
    canvas.height = 0
  }

  transparencyCache.set(source, result)
  return result
}
