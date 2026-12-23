<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  Check,
  Copy,
  Download,
  FolderDown,
  FolderOpen,
  Image as ImageIcon,
  LoaderCircle,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from '@lucide/vue'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Switch } from '../components/ui/switch'
import { toast } from '../stores/orders'
import {
  assetUrl,
  copyOrderFileImage,
  copyOrderNumberToClipboard,
  deleteOrderFile,
  fetchOrderFilePreview,
  getOrderFilesSettings,
  onOrderFilesSynced,
  openPath,
  pickAndUploadOrderFiles,
  pickOrderFilesSyncDir,
  saveOrderFileAs,
  saveOrderFilesSettings,
  saveOrderFilesToFolder,
  searchOrderFiles,
  syncOrderFilesFolder,
} from '../lib/tauri'
import type { OrderFileGroup, OrderFileItem, OrderFileKind, OrderFilesSettings } from '../types'

const emit = defineEmits<{
  'open-settings': []
}>()

const KIND_META: Record<OrderFileKind, { label: string; cls: string }> = {
  preview: { label: '效果图', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  normal: { label: '正常排版图', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  final: { label: '最终打印图', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  other: { label: '其他图片', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
}

const query = ref('')
const kindFilter = ref<'all' | OrderFileKind>('all')
const loading = ref(false)
const syncing = ref(false)
const uploading = ref(false)
const errorMessage = ref('')
const orders = ref<OrderFileGroup[]>([])
const totalFiles = ref(0)
const manualOrderNumber = ref('')

const settings = ref<OrderFilesSettings>({
  syncDir: '',
  autoSync: false,
  storageReady: false,
  storageLabel: '',
  mysqlReady: false,
})

const previewPaths = reactive<Record<string, string>>({})
const previewLoading = reactive<Record<string, boolean>>({})
const previewFailed = reactive<Record<string, string>>({})
const busyFileId = ref('')
const savingOrder = ref('')
const lightboxFile = ref<OrderFileItem | null>(null)
let stopSyncedListener: (() => void) | undefined

const filteredOrders = computed(() => {
  if (kindFilter.value === 'all') return orders.value
  return orders.value
    .map(group => ({
      ...group,
      files: group.files.filter(f => f.kind === kindFilter.value),
    }))
    .filter(group => group.files.length > 0)
})

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function previewSrc(file: OrderFileItem): string {
  const local = previewPaths[file.id] || file.localPath
  return local ? assetUrl(local) : ''
}

async function ensurePreview(file: OrderFileItem) {
  if (previewPaths[file.id]) return
  if (file.localPath) {
    previewPaths[file.id] = file.localPath
    return
  }
  if (previewLoading[file.id]) return
  previewLoading[file.id] = true
  delete previewFailed[file.id]
  try {
    previewPaths[file.id] = await fetchOrderFilePreview(file.id)
  } catch (err) {
    previewFailed[file.id] = String(err)
  } finally {
    previewLoading[file.id] = false
  }
}

async function loadSettings() {
  try {
    settings.value = await getOrderFilesSettings()
  } catch (err) {
    errorMessage.value = String(err)
  }
}

async function runSearch(customQuery?: string) {
  if (typeof customQuery === 'string') query.value = customQuery
  loading.value = true
  errorMessage.value = ''
  try {
    const res = await searchOrderFiles(query.value, 40)
    orders.value = res.orders
    totalFiles.value = res.totalFiles
    // Warm up preview cache for the first visible batch in background (4 at a time)
    const queue = res.orders.flatMap(g => g.files).slice(0, 24)
    void (async () => {
      const workers = Array.from({ length: 4 }, async () => {
        while (queue.length) {
          const item = queue.shift()
          if (item) await ensurePreview(item)
        }
      })
      await Promise.all(workers)
    })()
  } catch (err) {
    errorMessage.value = String(err)
    orders.value = []
    totalFiles.value = 0
  } finally {
    loading.value = false
  }
}

async function handleSyncFolder() {
  if (syncing.value) return
  syncing.value = true
  try {
    const res = await syncOrderFilesFolder(settings.value.syncDir)
    const msg = `扫描 ${res.scanned} 张：新增上传 ${res.uploaded} 张，已存在跳过 ${res.skipped} 张${res.failed ? `，失败 ${res.failed} 张` : ''}`
    toast(res.failed ? 'error' : 'ok', msg)
    if (res.errors.length) {
      errorMessage.value = res.errors.join('；')
    }
    await runSearch()
  } catch (err) {
    toast('error', String(err))
  } finally {
    syncing.value = false
  }
}

async function handlePickSyncDir() {
  try {
    const picked = await pickOrderFilesSyncDir()
    if (!picked) return
    settings.value = await saveOrderFilesSettings(picked, settings.value.autoSync)
    toast('ok', `同步目录已更新：${picked}`)
  } catch (err) {
    toast('error', String(err))
  }
}

async function handleToggleAutoSync(enabled: boolean) {
  try {
    settings.value = await saveOrderFilesSettings(settings.value.syncDir, enabled)
    toast('ok', enabled ? '已开启：每 30 秒自动上传桌面「自动生图存图」到共享存储' : '已关闭后台自动上传')
  } catch (err) {
    toast('error', String(err))
  }
}

async function handleManualUpload() {
  if (uploading.value) return
  uploading.value = true
  try {
    const res = await pickAndUploadOrderFiles(manualOrderNumber.value.trim() || undefined)
    if (!res) return
    toast(
      res.failed ? 'error' : 'ok',
      `上传完成：新增 ${res.uploaded} 张，跳过重复 ${res.skipped} 张${res.failed ? `，失败 ${res.failed} 张` : ''}`,
    )
    await runSearch()
  } catch (err) {
    toast('error', String(err))
  } finally {
    uploading.value = false
  }
}

async function handleCopyOrderNumber(orderNumber: string) {
  try {
    await copyOrderNumberToClipboard(orderNumber)
    toast('ok', `已复制订单号：${orderNumber}`)
  } catch (err) {
    toast('error', String(err))
  }
}

async function handleCopyImage(file: OrderFileItem) {
  busyFileId.value = file.id
  try {
    await copyOrderFileImage(file.id)
    toast('ok', `已复制图片到剪贴板，可直接 Ctrl+V 发送：${file.fileName}`)
  } catch (err) {
    toast('error', String(err))
  } finally {
    busyFileId.value = ''
  }
}

async function handleSaveAs(file: OrderFileItem) {
  busyFileId.value = file.id
  try {
    const saved = await saveOrderFileAs(file.id)
    if (saved) toast('ok', `已保存到：${saved}`)
  } catch (err) {
    toast('error', String(err))
  } finally {
    busyFileId.value = ''
  }
}

async function handleOpenExternal(file: OrderFileItem) {
  busyFileId.value = file.id
  try {
    const local = previewPaths[file.id] || file.localPath || (await fetchOrderFilePreview(file.id))
    previewPaths[file.id] = local
    await openPath(local)
  } catch (err) {
    toast('error', String(err))
  } finally {
    busyFileId.value = ''
  }
}

async function handleSaveOrderFolder(orderNumber: string) {
  savingOrder.value = orderNumber
  try {
    const res = await saveOrderFilesToFolder(orderNumber)
    if (!res) return
    toast(
      res.failed ? 'error' : 'ok',
      `整单导出完成：成功 ${res.saved} 张${res.failed ? `，失败 ${res.failed} 张` : ''} → ${res.folder}`,
    )
  } catch (err) {
    toast('error', String(err))
  } finally {
    savingOrder.value = ''
  }
}

async function handleDelete(file: OrderFileItem) {
  if (!window.confirm(`确定从云端查图索引中删除「${file.fileName}」吗？`)) return
  busyFileId.value = file.id
  try {
    await deleteOrderFile(file.id)
    toast('ok', `已删除：${file.fileName}`)
    if (lightboxFile.value?.id === file.id) lightboxFile.value = null
    await runSearch()
  } catch (err) {
    toast('error', String(err))
  } finally {
    busyFileId.value = ''
  }
}

function openLightbox(file: OrderFileItem) {
  lightboxFile.value = file
  void ensurePreview(file)
}

onMounted(async () => {
  await loadSettings()
  if (settings.value.mysqlReady) {
    await runSearch()
  }
  stopSyncedListener = await onOrderFilesSynced(res => {
    if (res.uploaded > 0) {
      toast('ok', `后台已自动同步 ${res.uploaded} 张新订单图到共享存储`)
      void runSearch()
    }
  })
})

onBeforeUnmount(() => {
  stopSyncedListener?.()
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#f5f7fb]">
    <!-- 顶部查询与同步工具栏 -->
    <header class="shrink-0 border-b border-[var(--stroke)] bg-white px-5 py-3.5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-base font-bold text-slate-900">云端订单查图</h1>
          <p class="mt-0.5 text-xs text-slate-500">
            直接复用「设置」里的共享存储（{{ settings.storageLabel || '未配置' }}）与共享 MySQL，输入订单号秒查效果图、正常排版图与最终打印图
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" :disabled="syncing || !settings.storageReady || !settings.mysqlReady" @click="handleSyncFolder">
            <LoaderCircle v-if="syncing" class="size-3.5 animate-spin" />
            <Upload v-else class="size-3.5" />
            {{ syncing ? '正在同步…' : '同步桌面「自动生图存图」' }}
          </Button>
          <Button type="button" size="sm" variant="outline" :disabled="uploading || !settings.storageReady || !settings.mysqlReady" @click="handleManualUpload">
            <LoaderCircle v-if="uploading" class="size-3.5 animate-spin" />
            <ImageIcon v-else class="size-3.5" />
            选图上传
          </Button>
          <Button type="button" size="sm" variant="outline" :disabled="loading" @click="runSearch()">
            <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
            刷新
          </Button>
        </div>
      </div>

      <!-- 配置未就绪提醒 -->
      <div
        v-if="!settings.storageReady || !settings.mysqlReady"
        class="mt-3 flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
      >
        <span>
          请先在「设置」中配置好
          <strong v-if="!settings.storageReady">共享存储（MinIO）</strong>
          <span v-if="!settings.storageReady && !settings.mysqlReady"> 和 </span>
          <strong v-if="!settings.mysqlReady">共享数据库（MySQL）</strong>
          后即可使用云端查图。
        </span>
        <Button type="button" size="xs" variant="outline" @click="emit('open-settings')">前往设置</Button>
      </div>

      <!-- 搜索栏 + 筛选 -->
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <form class="flex min-w-[260px] flex-1 items-center gap-2" @submit.prevent="runSearch()">
          <div class="relative flex-1">
            <Search class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <Input
              v-model="query"
              type="search"
              placeholder="输入完整订单号或后几位（如 110508），回车立即查询…"
              class="h-9 pl-9 pr-3 text-sm"
            />
          </div>
          <Button type="submit" size="sm" :disabled="loading">查图</Button>
          <Button v-if="query" type="button" size="sm" variant="ghost" @click="runSearch('')">清空</Button>
        </form>

        <div class="flex items-center gap-1 rounded-lg bg-slate-100 p-1 text-xs">
          <button
            v-for="tab in [
              { key: 'all', label: '全部' },
              { key: 'preview', label: '效果图' },
              { key: 'normal', label: '正常排版图' },
              { key: 'final', label: '最终打印图' },
            ] as const"
            :key="tab.key"
            type="button"
            class="rounded-md px-2.5 py-1 font-medium transition"
            :class="kindFilter === tab.key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
            @click="kindFilter = tab.key"
          >
            {{ tab.label }}
          </button>
        </div>
      </div>

      <!-- 同步目录与后台自动上传条 -->
      <div class="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-xs text-slate-600">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <span class="shrink-0 text-slate-400">本地同步目录：</span>
          <span class="max-w-[360px] truncate font-mono text-slate-700" :title="settings.syncDir">{{ settings.syncDir || '未设置' }}</span>
          <button type="button" class="shrink-0 text-[var(--accent)] hover:underline" @click="handlePickSyncDir">更改目录</button>
          <span class="text-slate-300">|</span>
          <Input
            v-model="manualOrderNumber"
            type="text"
            placeholder="手动选图上传时可填订单号（留空自动识别）"
            class="h-7 w-60 text-xs"
          />
        </div>

        <label class="flex shrink-0 cursor-pointer items-center gap-2 font-medium text-slate-700">
          <Switch :model-value="settings.autoSync" @update:model-value="handleToggleAutoSync" />
          <span>本机后台自动同步（每 30 秒）</span>
        </label>
      </div>
    </header>

    <!-- 主内容区 -->
    <main class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      <div v-if="errorMessage" class="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
        {{ errorMessage }}
      </div>

      <div v-if="!loading && filteredOrders.length === 0" class="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white py-16 text-center">
        <p class="text-sm font-medium text-slate-700">
          {{ query ? `没有找到包含「${query}」的云端订单图` : '云端暂无订单图片' }}
        </p>
        <p class="mt-1 text-xs text-slate-400">
          点击右上角「同步桌面『自动生图存图』」即可把本地生好的效果图、正常排版图、最终打印图一键传到 MinIO
        </p>
      </div>

      <div class="flex flex-col gap-4">
        <section
          v-for="group in filteredOrders"
          :key="group.orderNumber"
          class="rounded-2xl border border-[var(--stroke)] bg-white p-4 shadow-xs"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-mono text-sm font-bold text-slate-900">{{ group.orderNumber }}</span>
              <span
                v-if="group.latestVersion > 1"
                class="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-700"
              >
                最新第 {{ group.latestVersion }} 版
              </span>
              <span v-if="group.batchDate" class="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                {{ group.batchDate }}
              </span>
              <span class="text-xs text-slate-400">共 {{ group.files.length }} 张 · {{ group.updatedAt }}</span>
            </div>

            <div class="flex items-center gap-1.5">
              <Button type="button" size="xs" variant="outline" @click="handleCopyOrderNumber(group.orderNumber)">
                <Copy class="size-3.5" />
                复制订单号
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                :disabled="savingOrder === group.orderNumber"
                @click="handleSaveOrderFolder(group.orderNumber)"
              >
                <LoaderCircle v-if="savingOrder === group.orderNumber" class="size-3.5 animate-spin" />
                <FolderDown v-else class="size-3.5" />
                下载整单
              </Button>
            </div>
          </div>

          <div class="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            <article
              v-for="file in group.files"
              :key="file.id"
              class="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70 transition hover:border-indigo-300"
            >
              <button
                type="button"
                class="group relative flex h-44 w-full items-center justify-center overflow-hidden bg-[repeating-conic-gradient(#e2e8f0_0%_25%,#f8fafc_0%_50%)] bg-[length:14px_14px] p-2"
                @click="openLightbox(file)"
              >
                <img
                  v-if="previewSrc(file)"
                  :src="previewSrc(file)"
                  :alt="file.fileName"
                  class="max-h-full max-w-full rounded object-contain shadow-xs transition group-hover:scale-[1.02]"
                />
                <div v-else-if="previewLoading[file.id]" class="flex flex-col items-center gap-1 text-xs text-slate-400">
                  <LoaderCircle class="size-5 animate-spin" />
                  <span>加载预览…</span>
                </div>
                <div v-else-if="previewFailed[file.id]" class="px-2 text-center text-[11px] text-rose-500">
                  {{ previewFailed[file.id] }}
                </div>
                <div v-else class="flex flex-col items-center gap-1 text-xs text-slate-400">
                  <ImageIcon class="size-5" />
                  <span>点击从 MinIO 加载预览</span>
                </div>
              </button>

              <div class="flex flex-1 flex-col gap-2 bg-white p-2.5">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span
                    class="rounded border px-1.5 py-0.5 text-[11px] font-semibold"
                    :class="KIND_META[file.kind]?.cls || KIND_META.other.cls"
                  >
                    {{ KIND_META[file.kind]?.label || '其他图片' }}
                  </span>
                  <span
                    class="rounded px-1.5 py-0.5 text-[11px] font-semibold"
                    :class="file.versionNo === group.latestVersion && group.latestVersion > 1 ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-600'"
                  >
                    {{ file.versionLabel }}
                  </span>
                  <span class="ml-auto text-[11px] text-slate-400">{{ formatBytes(file.byteLength) }}</span>
                </div>

                <p class="truncate text-xs font-medium text-slate-800" :title="file.fileName">
                  {{ file.fileName }}
                </p>

                <div class="mt-auto flex items-center gap-1 pt-1">
                  <Button
                    type="button"
                    size="xs"
                    class="flex-1"
                    :disabled="busyFileId === file.id"
                    @click="handleCopyImage(file)"
                  >
                    <Check v-if="busyFileId === file.id" class="size-3.5" />
                    <Copy v-else class="size-3.5" />
                    复制图片
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    title="另存为原图"
                    :disabled="busyFileId === file.id"
                    @click="handleSaveAs(file)"
                  >
                    <Download class="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    title="系统看图打开"
                    :disabled="busyFileId === file.id"
                    @click="handleOpenExternal(file)"
                  >
                    <FolderOpen class="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    class="text-rose-500 hover:bg-rose-50 hover:text-rose-600"
                    title="删除记录"
                    :disabled="busyFileId === file.id"
                    @click="handleDelete(file)"
                  >
                    <Trash2 class="size-3.5" />
                  </Button>
                </div>
              </div>
            </article>
          </div>
        </section>
      </div>
    </main>

    <!-- 放大预览灯箱 -->
    <div
      v-if="lightboxFile"
      class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
      @click.self="lightboxFile = null"
    >
      <div class="flex max-h-[90vh] max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div class="flex items-center justify-between gap-4 border-b border-slate-200 px-4 py-3">
          <div class="min-w-0">
            <p class="truncate text-sm font-bold text-slate-900">{{ lightboxFile.fileName }}</p>
            <p class="text-xs text-slate-500">
              订单 {{ lightboxFile.orderNumber }} · {{ lightboxFile.versionLabel }} · {{ formatBytes(lightboxFile.byteLength) }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <Button type="button" size="xs" @click="handleCopyImage(lightboxFile)">
              <Copy class="size-3.5" />
              复制图片
            </Button>
            <Button type="button" size="xs" variant="outline" @click="handleSaveAs(lightboxFile)">
              <Download class="size-3.5" />
              另存原图
            </Button>
            <Button type="button" size="icon-sm" variant="ghost" @click="lightboxFile = null">
              <X class="size-4" />
            </Button>
          </div>
        </div>
        <div class="flex flex-1 items-center justify-center overflow-auto bg-[repeating-conic-gradient(#e2e8f0_0%_25%,#f8fafc_0%_50%)] bg-[length:18px_18px] p-4">
          <img
            v-if="previewSrc(lightboxFile)"
            :src="previewSrc(lightboxFile)"
            :alt="lightboxFile.fileName"
            class="max-h-[76vh] max-w-full object-contain"
          />
          <LoaderCircle v-else class="size-8 animate-spin text-slate-400" />
        </div>
      </div>
    </div>
  </div>
</template>
