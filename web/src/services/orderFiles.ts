export type OrderFileKind = 'preview' | 'normal' | 'final' | 'other'

export interface OrderFileItem {
  id: string
  orderNumber: string
  batchDate: string
  kind: OrderFileKind
  versionNo: number
  versionLabel: string
  fileName: string
  mime: string
  byteLength: number
  sha256: string
  createdAt: string
  previewUrl: string
  downloadUrl: string
}

export interface OrderFileGroup {
  orderNumber: string
  batchDate: string
  latestVersion: number
  updatedAt: string
  files: OrderFileItem[]
}

export interface OrderFilesSearchResponse {
  query: string
  totalOrders: number
  totalFiles: number
  orders: OrderFileGroup[]
}

export interface ParsedOrderFileMeta {
  orderNumber: string
  kind: OrderFileKind
  versionNo: number
  versionLabel: string
  batchDate: string
}

export interface UploadOrderFileResult {
  item: OrderFileItem
  deduplicated: boolean
}

const CN_DIGITS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
}

export const ORDER_FILE_KIND_META: Record<OrderFileKind, { label: string; badgeClass: string }> = {
  preview: { label: '效果图', badgeClass: 'bg-amber-100 text-amber-800 border-amber-200' },
  normal: { label: '正常排版图', badgeClass: 'bg-sky-100 text-sky-800 border-sky-200' },
  final: { label: '最终打印图', badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  other: { label: '其他图片', badgeClass: 'bg-slate-100 text-slate-700 border-slate-200' },
}

export function versionLabelOf(n: number): string {
  const fixed: Record<number, string> = { 1: '第一版', 2: '第二版', 3: '第三版', 4: '第四版', 5: '第五版' }
  return fixed[n] ?? `第${n}版`
}

export function inferMimeFromName(fileName: string, fallbackType = ''): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (fallbackType && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(fallbackType)) {
    return fallbackType
  }
  return 'image/png'
}

export function parseOrderFileName(fileName: string, fallbackOrder = '', fallbackBatchDate = ''): ParsedOrderFileMeta {
  const base = fileName.replace(/\.[^.]+$/, '').trim()
  let kind: OrderFileKind = 'other'
  if (/最终打印图/.test(base)) kind = 'final'
  else if (/正常排版图/.test(base)) kind = 'normal'
  else if (/效果图|预览图/.test(base)) kind = 'preview'

  let versionNo = 1
  let versionLabel = '第一版'
  const cnVer = base.match(/第([一二三四五六七八九十\d]+)版/)
  if (cnVer?.[1]) {
    const raw = cnVer[1]
    const parsed = /^\d+$/.test(raw) ? Number(raw) : (CN_DIGITS[raw] ?? 1)
    if (parsed >= 1 && parsed <= 99) {
      versionNo = parsed
      versionLabel = `第${raw}版`
    }
  } else {
    const vMatch = base.match(/(?:^|[_\-\s])v(\d{1,2})(?:$|[_\-\s])/i)
    if (vMatch?.[1]) {
      const parsed = Number(vMatch[1])
      if (parsed >= 1 && parsed <= 99) {
        versionNo = parsed
        versionLabel = versionLabelOf(parsed)
      }
    }
  }

  let orderNumber = fallbackOrder.trim()
  if (!orderNumber) {
    const stripped = base
      .replace(/[_\-\s]*第[一二三四五六七八九十\d]+版/g, '')
      .replace(/[_\-\s]*(?:最终打印图|正常排版图|效果图|预览图).*$/g, '')
      .replace(/[_\-\s]+$/g, '')
      .trim()
    const firstToken = stripped.split('_')[0]?.trim() ?? ''
    orderNumber = firstToken || stripped || base
  }

  let batchDate = fallbackBatchDate.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(batchDate)) {
    const dateMatch = fileName.match(/(\d{4}-\d{2}-\d{2})/)
    batchDate = dateMatch?.[1] ?? ''
  }

  return { orderNumber, kind, versionNo, versionLabel, batchDate }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

// Pure-JS SHA-256 fallback for plain HTTP LAN contexts where crypto.subtle is unavailable.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

export function sha256HexSync(data: Uint8Array): string {
  const len = data.length
  const totalLen = ((len + 9 + 63) >> 6) << 6
  const padded = new Uint8Array(totalLen)
  padded.set(data)
  padded[len] = 0x80
  const view = new DataView(padded.buffer)
  const bitLenHi = Math.floor((len * 8) / 0x100000000)
  const bitLenLo = (len * 8) >>> 0
  view.setUint32(totalLen - 8, bitLenHi, false)
  view.setUint32(totalLen - 4, bitLenLo, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3)
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0
      d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('')
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const hash = await globalThis.crypto.subtle.digest('SHA-256', buffer)
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
  }
  return sha256HexSync(new Uint8Array(buffer))
}

async function readEnvelope<T>(res: Response): Promise<T> {
  const payload = await res.json().catch(() => null)
  if (!res.ok || !payload || payload.code !== 0) {
    throw new Error(payload?.message || `请求失败（HTTP ${res.status}）`)
  }
  return payload.data as T
}

export async function searchOrderFiles(query = '', limit = 30): Promise<OrderFilesSearchResponse> {
  const params = new URLSearchParams()
  if (query.trim()) params.set('q', query.trim())
  params.set('limit', String(limit))
  const res = await fetch(`/api/v1/order-files?${params.toString()}`, { cache: 'no-store' })
  return readEnvelope<OrderFilesSearchResponse>(res)
}

export async function uploadOrderFile(
  file: File,
  overrides: Partial<ParsedOrderFileMeta> = {},
): Promise<UploadOrderFileResult> {
  const parsed = parseOrderFileName(file.name, overrides.orderNumber ?? '', overrides.batchDate ?? '')
  const orderNumber = (overrides.orderNumber ?? parsed.orderNumber).trim()
  if (!orderNumber) throw new Error(`无法从文件名「${file.name}」识别订单号，请先填写订单号`)

  const kind = overrides.kind ?? parsed.kind
  const versionNo = overrides.versionNo ?? parsed.versionNo
  const versionLabel = overrides.versionLabel ?? parsed.versionLabel
  const batchDate = overrides.batchDate ?? (parsed.batchDate || new Date().toISOString().slice(0, 10))
  const mime = inferMimeFromName(file.name, file.type)
  const buf = await file.arrayBuffer()
  const sha256 = await sha256Hex(buf)

  const basePayload = {
    orderNumber,
    batchDate,
    kind,
    versionNo,
    versionLabel,
    fileName: file.name,
    mime,
    byteLength: buf.byteLength,
    sha256,
  }

  const presignRes = await fetch('/api/v1/order-files/presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(basePayload),
  })
  const presign = await readEnvelope<{
    exists: boolean
    item?: OrderFileItem
    uploadMode?: 'server' | 'qiniu'
    uploadUrl?: string
    token?: string
    objectKey?: string
  }>(presignRes)

  if (presign.exists && presign.item) {
    return { item: presign.item, deduplicated: true }
  }

  if (presign.uploadMode === 'server') {
    const form = new FormData()
    form.append('orderNumber', orderNumber)
    form.append('batchDate', batchDate)
    form.append('kind', kind)
    form.append('versionNo', String(versionNo))
    form.append('versionLabel', versionLabel)
    form.append('fileName', file.name)
    form.append('mime', mime)
    form.append('file', new Blob([buf], { type: mime }), file.name)

    const uploadRes = await fetch(presign.uploadUrl || '/api/v1/order-files/upload', {
      method: 'POST',
      body: form,
    })
    const uploaded = await readEnvelope<{ item: OrderFileItem; deduplicated?: boolean }>(uploadRes)
    return { item: uploaded.item, deduplicated: Boolean(uploaded.deduplicated) }
  }

  if (!presign.uploadUrl || !presign.token || !presign.objectKey) {
    throw new Error('服务端返回的存储上传凭证不完整')
  }

  const form = new FormData()
  form.append('token', presign.token)
  form.append('key', presign.objectKey)
  form.append('file', new Blob([buf], { type: mime }), file.name)

  const qiniuRes = await fetch(presign.uploadUrl, { method: 'POST', body: form })
  // Qiniu returns 614 if the exact object key was already uploaded on an earlier interrupted attempt.
  if (!qiniuRes.ok && qiniuRes.status !== 614) {
    const detail = await qiniuRes.text().catch(() => '')
    throw new Error(`上传对象存储失败（HTTP ${qiniuRes.status}）${detail ? `: ${detail.slice(0, 120)}` : ''}`)
  }

  const completeRes = await fetch('/api/v1/order-files/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...basePayload, objectKey: presign.objectKey }),
  })
  const complete = await readEnvelope<{ item: OrderFileItem; deduplicated?: boolean }>(completeRes)
  return { item: complete.item, deduplicated: Boolean(complete.deduplicated) }
}

export async function deleteOrderFile(id: string): Promise<void> {
  const res = await fetch(`/api/v1/order-files/${encodeURIComponent(id)}`, { method: 'DELETE' })
  await readEnvelope<{ deleted: boolean }>(res)
}
