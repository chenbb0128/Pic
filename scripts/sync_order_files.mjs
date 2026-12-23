#!/usr/bin/env node
/**
 * 将桌面「自动生图存图」目录中的 效果图 / 正常排版图 / 最终打印图
 * 自动解析订单号、版本与类型后，直传到七牛云并登记到 /api/v1/order-files。
 *
 * 用法示例：
 *   1. 单次同步全部日期目录：
 *      node scripts/sync_order_files.mjs --api https://你的域名
 *   2. 仅同步指定日期：
 *      node scripts/sync_order_files.mjs --api https://你的域名 --date 2026-12-23
 *   3. 后台常驻监听（每 15 秒增量检查新图并自动上传）：
 *      node scripts/sync_order_files.mjs --api https://你的域名 --watch
 *
 * 也可以将常用配置保存在 scripts/.order-files-sync.json：
 *   { "apiUrl": "https://你的域名", "token": "" }
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const CN_DIGITS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
const IMAGE_EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

export function parseOrderFilePath(filePath) {
  const fileName = path.basename(filePath)
  const ext = path.extname(fileName).toLowerCase()
  const mime = IMAGE_EXT_MIME[ext]
  if (!mime) return null

  const base = fileName.slice(0, -ext.length).trim()
  let kind = 'other'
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
        const fixed = { 1: '第一版', 2: '第二版', 3: '第三版', 4: '第四版', 5: '第五版' }
        versionLabel = fixed[parsed] ?? `第${parsed}版`
      }
    }
  }

  const stripped = base
    .replace(/[_\-\s]*第[一二三四五六七八九十\d]+版/g, '')
    .replace(/[_\-\s]*(?:最终打印图|正常排版图|效果图|预览图).*$/g, '')
    .replace(/[_\-\s]+$/g, '')
    .trim()
  const orderNumber = stripped.split('_')[0]?.trim() || stripped || base

  const parentDir = path.basename(path.dirname(filePath))
  const batchDate = /^\d{4}-\d{2}-\d{2}$/.test(parentDir)
    ? parentDir
    : (filePath.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? '')

  return { filePath, fileName, mime, orderNumber, kind, versionNo, versionLabel, batchDate }
}

export function collectImageFiles(rootDir, dateFilter = '') {
  if (!fs.existsSync(rootDir)) return []
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (dateFilter && dir === rootDir && /^\d{4}-\d{2}-\d{2}$/.test(entry.name) && entry.name !== dateFilter) {
          continue
        }
        walk(full)
      } else if (entry.isFile()) {
        const parsed = parseOrderFilePath(full)
        if (parsed) out.push(parsed)
      }
    }
  }
  walk(rootDir)
  out.sort((a, b) => a.filePath.localeCompare(b.filePath))
  return out
}

async function readEnvelope(res) {
  const payload = await res.json().catch(() => null)
  if (!res.ok || !payload || payload.code !== 0) {
    throw new Error(payload?.message || `HTTP ${res.status}`)
  }
  return payload.data
}

export async function uploadSingleFile(meta, { apiUrl, token = '', fetchImpl = fetch }) {
  const buf = fs.readFileSync(meta.filePath)
  if (!buf.length) return { status: 'empty' }
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`

  const basePayload = {
    orderNumber: meta.orderNumber,
    batchDate: meta.batchDate,
    kind: meta.kind,
    versionNo: meta.versionNo,
    versionLabel: meta.versionLabel,
    fileName: meta.fileName,
    mime: meta.mime,
    byteLength: buf.length,
    sha256,
  }

  const base = apiUrl.replace(/\/+$/, '')
  const presignRes = await fetchImpl(`${base}/api/v1/order-files/presign`, {
    method: 'POST',
    headers,
    body: JSON.stringify(basePayload),
  })
  const presign = await readEnvelope(presignRes)
  if (presign.exists) {
    return { status: 'skipped', sha256, item: presign.item }
  }

  if (presign.uploadMode === 'server') {
    const form = new FormData()
    form.append('orderNumber', meta.orderNumber)
    form.append('batchDate', meta.batchDate)
    form.append('kind', meta.kind)
    form.append('versionNo', String(meta.versionNo))
    form.append('versionLabel', meta.versionLabel)
    form.append('fileName', meta.fileName)
    form.append('mime', meta.mime)
    form.append('file', new Blob([buf], { type: meta.mime }), meta.fileName)
    const uploadHeaders = token ? { Authorization: `Bearer ${token}` } : {}
    const uploadPath = presign.uploadUrl?.startsWith('http') ? presign.uploadUrl : `${base}${presign.uploadUrl || '/api/v1/order-files/upload'}`
    const uploadRes = await fetchImpl(uploadPath, { method: 'POST', headers: uploadHeaders, body: form })
    const uploaded = await readEnvelope(uploadRes)
    return { status: uploaded.deduplicated ? 'skipped' : 'uploaded', sha256, item: uploaded.item }
  }

  const form = new FormData()
  form.append('token', presign.token)
  form.append('key', presign.objectKey)
  form.append('file', new Blob([buf], { type: meta.mime }), meta.fileName)
  const qiniuRes = await fetchImpl(presign.uploadUrl, { method: 'POST', body: form })
  if (!qiniuRes.ok && qiniuRes.status !== 614) {
    const detail = await qiniuRes.text().catch(() => '')
    throw new Error(`对象存储上传失败 HTTP ${qiniuRes.status}: ${detail.slice(0, 120)}`)
  }

  const completeRes = await fetchImpl(`${base}/api/v1/order-files/complete`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...basePayload, objectKey: presign.objectKey }),
  })
  const complete = await readEnvelope(completeRes)
  return { status: complete.deduplicated ? 'skipped' : 'uploaded', sha256, item: complete.item }
}

function parseArgs(argv) {
  const opts = {
    dir: path.join(os.homedir(), 'Desktop', '自动生图存图'),
    apiUrl: process.env.ORDER_FILES_API_URL || '',
    token: process.env.ORDER_FILES_UPLOAD_TOKEN || '',
    date: '',
    watch: false,
    intervalSec: 15,
  }
  const configPath = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '.order-files-sync.json')
  if (fs.existsSync(configPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'))
      if (!opts.apiUrl && saved.apiUrl) opts.apiUrl = saved.apiUrl
      if (!opts.token && saved.token) opts.token = saved.token
      if (saved.dir) opts.dir = saved.dir
    } catch {
      // ignore invalid local config
    }
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--api' && argv[i + 1]) opts.apiUrl = argv[++i]
    else if (arg === '--token' && argv[i + 1]) opts.token = argv[++i]
    else if (arg === '--dir' && argv[i + 1]) opts.dir = argv[++i]
    else if (arg === '--date' && argv[i + 1]) opts.date = argv[++i]
    else if (arg === '--watch') opts.watch = true
    else if (arg === '--interval' && argv[i + 1]) opts.intervalSec = Math.max(5, Number(argv[++i]) || 15)
  }
  return opts
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.apiUrl) {
    console.error('请指定服务地址，例如：node scripts/sync_order_files.mjs --api https://你的域名 [--watch]')
    process.exit(1)
  }
  const syncedKeys = new Set()

  const runOnce = async () => {
    const files = collectImageFiles(opts.dir, opts.date)
    let uploaded = 0
    let skipped = 0
    let failed = 0
    for (const meta of files) {
      let stat
      try {
        stat = fs.statSync(meta.filePath)
      } catch {
        continue
      }
      // Avoid reading a file that is still actively being written (mtime < 1.5s ago)
      if (opts.watch && Date.now() - stat.mtimeMs < 1500) continue
      const cacheKey = `${meta.filePath}|${stat.size}|${Math.floor(stat.mtimeMs)}`
      if (syncedKeys.has(cacheKey)) continue
      try {
        const res = await uploadSingleFile(meta, { apiUrl: opts.apiUrl, token: opts.token })
        if (res.status === 'uploaded') {
          uploaded++
          console.log(`[上传成功] ${meta.orderNumber} (${meta.versionLabel} · ${meta.kind}) -> ${meta.fileName}`)
        } else if (res.status === 'skipped') {
          skipped++
        }
        syncedKeys.add(cacheKey)
      } catch (err) {
        failed++
        console.error(`[上传失败] ${meta.fileName}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (!opts.watch || uploaded > 0 || failed > 0) {
      console.log(`[同步完成] 扫描 ${files.length} 张 · 新增上传 ${uploaded} · 已存在跳过 ${skipped} · 失败 ${failed}`)
    }
  }

  await runOnce()
  if (opts.watch) {
    console.log(`[监听中] 目录：${opts.dir}，每 ${opts.intervalSec} 秒检查新增图片并自动上传七牛云…`)
    setInterval(() => {
      void runOnce()
    }, opts.intervalSec * 1000)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void main()
}
