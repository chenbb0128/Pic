<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  ORDER_FILE_KIND_META,
  deleteOrderFile,
  formatBytes,
  parseOrderFileName,
  searchOrderFiles,
  uploadOrderFile,
  type OrderFileGroup,
  type OrderFileItem,
  type OrderFileKind,
} from '../services/orderFiles'

interface UploadTaskRow {
  id: string
  fileName: string
  orderNumber: string
  status: 'uploading' | 'done' | 'skipped' | 'error'
  message: string
}

const query = ref('')
const loading = ref(false)
const errorMessage = ref('')
const orders = ref<OrderFileGroup[]>([])
const totalFiles = ref(0)
const kindFilter = ref<'all' | OrderFileKind>('all')
const toastMessage = ref('')

const showUploader = ref(false)
const manualOrderNumber = ref('')
const isDragging = ref(false)
const uploadTasks = ref<UploadTaskRow[]>([])
const uploading = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const lightboxFile = ref<OrderFileItem | null>(null)
const copyingId = ref('')
const deletingId = ref('')

let toastTimer: ReturnType<typeof setTimeout> | null = null
function showToast(msg: string) {
  toastMessage.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastMessage.value = ''
  }, 2600)
}

const filteredOrders = computed(() => {
  if (kindFilter.value === 'all') return orders.value
  return orders.value
    .map((group) => ({
      ...group,
      files: group.files.filter((f) => f.kind === kindFilter.value),
    }))
    .filter((group) => group.files.length > 0)
})

async function runSearch(customQuery?: string) {
  if (typeof customQuery === 'string') query.value = customQuery
  loading.value = true
  errorMessage.value = ''
  try {
    const data = await searchOrderFiles(query.value, 40)
    orders.value = data.orders
    totalFiles.value = data.totalFiles
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err)
    orders.value = []
    totalFiles.value = 0
  } finally {
    loading.value = false
  }
}

function clearSearch() {
  query.value = ''
  void runSearch('')
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function copyOrderNumber(orderNumber: string) {
  try {
    await navigator.clipboard.writeText(orderNumber)
    showToast(`已复制订单号：${orderNumber}`)
  } catch {
    showToast('复制失败，请手动选中复制')
  }
}

async function copyImage(file: OrderFileItem) {
  copyingId.value = file.id
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
      throw new Error('当前浏览器不支持直接复制图片，请点击「下载原图」')
    }
    const res = await fetch(file.previewUrl)
    if (!res.ok) throw new Error('拉取图片失败')
    const blob = await res.blob()
    let pngBlob = blob
    if (blob.type !== 'image/png') {
      const bitmap = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
      bitmap.close()
      pngBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((out) => (out ? resolve(out) : reject(new Error('转 PNG 失败'))), 'image/png')
      })
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
    showToast(`已复制图片：${file.fileName}`)
  } catch (err) {
    showToast(err instanceof Error ? err.message : '复制图片失败，请直接下载')
  } finally {
    copyingId.value = ''
  }
}

async function handleDelete(file: OrderFileItem) {
  if (!window.confirm(`确定从云端索引删除「${file.fileName}」吗？`)) return
  deletingId.value = file.id
  try {
    await deleteOrderFile(file.id)
    showToast(`已删除：${file.fileName}`)
    await runSearch()
  } catch (err) {
    showToast(err instanceof Error ? err.message : '删除失败')
  } finally {
    deletingId.value = ''
  }
}

async function handleFiles(fileList: FileList | File[]) {
  const files = Array.from(fileList).filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f.name) || f.type.startsWith('image/'))
  if (!files.length) {
    showToast('请选择 PNG / JPG / WEBP / GIF 图片文件')
    return
  }
  uploading.value = true
  showUploader.value = true
  let uploadedCount = 0
  let skippedCount = 0

  for (const file of files) {
    const parsed = parseOrderFileName(file.name, manualOrderNumber.value)
    const row: UploadTaskRow = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      fileName: file.name,
      orderNumber: parsed.orderNumber,
      status: 'uploading',
      message: '上传云端存储中…',
    }
    uploadTasks.value.unshift(row)
    try {
      const result = await uploadOrderFile(file, manualOrderNumber.value.trim() ? { orderNumber: manualOrderNumber.value.trim() } : {})
      if (result.deduplicated) {
        row.status = 'skipped'
        row.message = '云端已存在，自动跳过'
        skippedCount++
      } else {
        row.status = 'done'
        row.message = `已上传（${result.item.versionLabel} · ${ORDER_FILE_KIND_META[result.item.kind].label}）`
        uploadedCount++
      }
    } catch (err) {
      row.status = 'error'
      row.message = err instanceof Error ? err.message : String(err)
    }
  }

  uploading.value = false
  showToast(`上传完成：新增 ${uploadedCount} 张，跳过重复 ${skippedCount} 张`)
  await runSearch()
}

function onInputFiles(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.files?.length) {
    void handleFiles(input.files)
    input.value = ''
  }
}

function onDrop(event: DragEvent) {
  isDragging.value = false
  if (event.dataTransfer?.files?.length) {
    void handleFiles(event.dataTransfer.files)
  }
}

onMounted(() => {
  void runSearch()
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto bg-slate-100">
    <div class="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-5 sm:px-6">
      <!-- 顶部搜索栏 -->
      <section class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 class="text-lg font-bold text-slate-900">订单云端查图（共享存储）</h1>
            <p class="mt-0.5 text-xs text-slate-500">
              输入完整订单号或后几位即可查取该单全部效果图、正常排版图、最终打印图及改版历史
            </p>
          </div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
              @click="showUploader = !showUploader"
            >
              {{ showUploader ? '收起上传区' : '+ 批量上传到云端' }}
            </button>
            <button
              type="button"
              class="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              :disabled="loading"
              @click="runSearch()"
            >
              刷新
            </button>
          </div>
        </div>

        <form class="mt-4 flex flex-col gap-2 sm:flex-row" @submit.prevent="runSearch()">
          <div class="relative flex-1">
            <input
              v-model="query"
              type="search"
              placeholder="输入订单号（支持后 6 位模糊搜索，如 110508 或 261222-467958505110508）"
              class="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-100"
            />
          </div>
          <div class="flex gap-2">
            <button
              type="submit"
              class="flex-1 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 sm:flex-none"
              :disabled="loading"
            >
              {{ loading ? '查询中…' : '查订单图' }}
            </button>
            <button
              v-if="query"
              type="button"
              class="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50"
              @click="clearSearch"
            >
              清空
            </button>
          </div>
        </form>

        <!-- 类型筛选 + 统计 -->
        <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              v-for="tab in [
                { key: 'all', label: '全部类型' },
                { key: 'preview', label: '效果图' },
                { key: 'normal', label: '正常排版图' },
                { key: 'final', label: '最终打印图' },
              ] as const"
              :key="tab.key"
              type="button"
              class="rounded-lg px-2.5 py-1 font-medium transition"
              :class="kindFilter === tab.key ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'"
              @click="kindFilter = tab.key"
            >
              {{ tab.label }}
            </button>
          </div>
          <div class="text-slate-500">
            当前显示 <strong class="text-slate-800">{{ filteredOrders.length }}</strong> 个订单 /
            <strong class="text-slate-800">{{ totalFiles }}</strong> 张图片
          </div>
        </div>
      </section>

      <!-- 拖拽/手动上传区 -->
      <section v-if="showUploader" class="rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-sm font-bold text-slate-900">批量上传图片到云端共享存储（MinIO / 七牛云）</h2>
          <input
            v-model="manualOrderNumber"
            type="text"
            placeholder="可选：手动指定订单号（留空则自动从文件名识别）"
            class="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-indigo-500 sm:w-80"
          />
        </div>

        <div
          class="mt-3 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-7 text-center transition"
          :class="isDragging ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 bg-slate-50 hover:border-indigo-400'"
          @dragover.prevent="isDragging = true"
          @dragleave.prevent="isDragging = false"
          @drop.prevent="onDrop"
          @click="fileInput?.click()"
        >
          <input
            ref="fileInput"
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,image/gif"
            class="hidden"
            @change="onInputFiles"
          />
          <p class="text-sm font-semibold text-slate-700">
            {{ uploading ? '正在上传到云端存储…' : '点击选择或把图片拖到这里（支持一次拖几十张）' }}
          </p>
          <p class="mt-1 text-xs text-slate-500">
            自动识别文件名里的「订单号 / 第二版 / 效果图 / 正常排版图 / 最终打印图」，重复图片自动跳过不浪费空间
          </p>
        </div>

        <div v-if="uploadTasks.length" class="mt-3 max-h-48 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-2 text-xs">
          <div
            v-for="task in uploadTasks.slice(0, 30)"
            :key="task.id"
            class="flex items-center justify-between gap-2 border-b border-slate-200/70 px-2 py-1.5 last:border-b-0"
          >
            <div class="min-w-0 truncate font-medium text-slate-700">
              <span class="mr-1.5 text-slate-400">[{{ task.orderNumber || '未识别' }}]</span>
              {{ task.fileName }}
            </div>
            <span
              class="shrink-0 font-medium"
              :class="{
                'text-indigo-600': task.status === 'uploading',
                'text-emerald-600': task.status === 'done',
                'text-amber-600': task.status === 'skipped',
                'text-rose-600': task.status === 'error',
              }"
            >
              {{ task.message }}
            </span>
          </div>
        </div>
      </section>

      <!-- 错误提示 -->
      <div v-if="errorMessage" class="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
        {{ errorMessage }}
      </div>

      <!-- 订单列表 -->
      <div v-if="!loading && !errorMessage && filteredOrders.length === 0" class="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center text-sm text-slate-500">
        {{ query ? `未找到包含「${query}」的订单图片` : '云端暂无订单图片，点击右上角「批量上传到七牛云」或运行本机自动同步脚本即可开始使用' }}
      </div>

      <section
        v-for="group in filteredOrders"
        :key="group.orderNumber"
        class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono text-base font-bold text-slate-900">{{ group.orderNumber }}</span>
            <span
              v-if="group.latestVersion > 1"
              class="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-700"
            >
              最新第 {{ group.latestVersion }} 版
            </span>
            <span v-if="group.batchDate" class="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
              {{ group.batchDate }}
            </span>
            <span class="text-xs text-slate-400">共 {{ group.files.length }} 张 · 更新于 {{ formatTime(group.updatedAt) }}</span>
          </div>
          <button
            type="button"
            class="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
            @click="copyOrderNumber(group.orderNumber)"
          >
            复制订单号
          </button>
        </div>

        <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <article
            v-for="file in group.files"
            :key="file.id"
            class="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70 transition hover:border-indigo-300"
          >
            <button
              type="button"
              class="group relative flex h-52 w-full items-center justify-center overflow-hidden bg-[repeating-conic-gradient(#e2e8f0_0%_25%,#f8fafc_0%_50%)] bg-[length:16px_16px] p-2"
              @click="lightboxFile = file"
            >
              <img
                :src="file.previewUrl"
                :alt="file.fileName"
                loading="lazy"
                class="max-h-full max-w-full rounded object-contain shadow-sm transition group-hover:scale-[1.02]"
              />
              <span class="absolute right-2 top-2 rounded-md bg-slate-900/70 px-2 py-0.5 text-[11px] text-white opacity-0 transition group-hover:opacity-100">
                点击放大
              </span>
            </button>

            <div class="flex flex-1 flex-col gap-2 bg-white p-3">
              <div class="flex flex-wrap items-center gap-1.5">
                <span
                  class="rounded-md border px-2 py-0.5 text-[11px] font-semibold"
                  :class="ORDER_FILE_KIND_META[file.kind]?.badgeClass || ORDER_FILE_KIND_META.other.badgeClass"
                >
                  {{ ORDER_FILE_KIND_META[file.kind]?.label || '其他图片' }}
                </span>
                <span
                  class="rounded-md px-2 py-0.5 text-[11px] font-semibold"
                  :class="file.versionNo === group.latestVersion && group.latestVersion > 1 ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-600'"
                >
                  {{ file.versionLabel }}
                </span>
                <span class="ml-auto text-[11px] text-slate-400">{{ formatBytes(file.byteLength) }}</span>
              </div>

              <p class="truncate text-xs font-medium text-slate-800" :title="file.fileName">
                {{ file.fileName }}
              </p>

              <div class="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                <a
                  :href="file.downloadUrl"
                  :download="file.fileName"
                  target="_blank"
                  rel="noopener"
                  class="flex-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-center text-xs font-semibold text-white hover:bg-indigo-700"
                >
                  下载原图
                </a>
                <button
                  type="button"
                  class="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  :disabled="copyingId === file.id"
                  @click="copyImage(file)"
                >
                  {{ copyingId === file.id ? '复制中…' : '复制图片' }}
                </button>
                <button
                  type="button"
                  class="rounded-lg border border-rose-200 bg-white px-2 py-1.5 text-xs text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                  :disabled="deletingId === file.id"
                  @click="handleDelete(file)"
                >
                  删
                </button>
              </div>
            </div>
          </article>
        </div>
      </section>
    </div>

    <!-- 放大预览灯箱 -->
    <div
      v-if="lightboxFile"
      class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
      @click.self="lightboxFile = null"
    >
      <div class="flex max-h-[92vh] max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div class="flex items-center justify-between gap-4 border-b border-slate-200 px-4 py-3">
          <div class="min-w-0">
            <p class="truncate text-sm font-bold text-slate-900">{{ lightboxFile.fileName }}</p>
            <p class="text-xs text-slate-500">
              订单 {{ lightboxFile.orderNumber }} · {{ lightboxFile.versionLabel }} · {{ formatBytes(lightboxFile.byteLength) }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <a
              :href="lightboxFile.downloadUrl"
              :download="lightboxFile.fileName"
              target="_blank"
              rel="noopener"
              class="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              下载原图
            </a>
            <button
              type="button"
              class="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              @click="lightboxFile = null"
            >
              关闭
            </button>
          </div>
        </div>
        <div class="flex flex-1 items-center justify-center overflow-auto bg-[repeating-conic-gradient(#e2e8f0_0%_25%,#f8fafc_0%_50%)] bg-[length:20px_20px] p-4">
          <img :src="lightboxFile.previewUrl" :alt="lightboxFile.fileName" class="max-h-[78vh] max-w-full object-contain" />
        </div>
      </div>
    </div>

    <!-- Toast -->
    <div
      v-if="toastMessage"
      class="fixed bottom-5 right-5 z-50 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-lg"
    >
      {{ toastMessage }}
    </div>
  </div>
</template>
