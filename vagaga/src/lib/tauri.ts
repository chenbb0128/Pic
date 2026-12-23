import { invoke } from '@tauri-apps/api/core'
import { convertFileSrc } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { SavedTemplate, TemplateDraft, TemplateInfo } from '../types'
import type {
  AppInfo,
  ClaimResponse,
  CloudConfig,
  CloudNotice,
  OrderDetail,
  OrderEntry,
  OrderFilesBatchSaveResult,
  OrderFilesSearchResult,
  OrderFilesSettings,
  OrderFilesSyncResult,
  OrderImage,
  OrderSort,
  OrderSummary,
  PaidanEvent,
  MysqlConfig,
  CutoutConfig,
  Production,
  QiniuDevice,
  QiniuSettings,
  QiniuSettingsInput,
  QiniuStatus,
  ShopCatalog,
  WorkflowOrder,
  WorkflowResult,
  WorkflowRole,
  WorkflowSettings,
} from '../types'

export function listShops(): Promise<ShopCatalog> {
  return invoke('list_shops')
}

export function saveShop(id: string | null, name: string, active: boolean): Promise<ShopCatalog> {
  return invoke('save_shop', { id, name, active })
}

export function assignLegacyShops(numbers: string[], shopId: string): Promise<ShopCatalog> {
  return invoke('assign_legacy_shops', { numbers, shopId })
}

export function setShopOrdersArchived(shopId: string, numbers: string[], archived: boolean): Promise<ShopCatalog> {
  return invoke('set_shop_orders_archived', { shopId, numbers, archived })
}

export function listOrders(): Promise<OrderSummary[]> {
  return invoke('list_orders')
}

export function listOrderEntries(): Promise<OrderEntry[]> {
  return invoke('list_order_entries')
}

export function getOrderSort(): Promise<OrderSort> {
  return invoke('get_order_sort')
}

export function saveOrderSort(sort: OrderSort): Promise<void> {
  return invoke('save_order_sort', { sort })
}

export function getOrder(id: string): Promise<OrderDetail | null> {
  return invoke('get_order', { id })
}

export function setImageTemplates(imageId: string, templates: { templateId: string; quantity: number }[]): Promise<void> {
  return invoke('set_image_templates', { imageId, templates })
}

export function setImageRemark(imageId: string, remark: string): Promise<void> {
  return invoke('set_image_remark', { imageId, remark })
}

export function deleteImage(imageId: string): Promise<void> {
  return invoke('delete_image', { imageId })
}

export function deleteOrder(id: string): Promise<void> {
  return invoke('delete_order', { id })
}

export function getAppInfo(): Promise<AppInfo> {
  return invoke('get_app_info')
}

export function copyImageToClipboard(imageId: string): Promise<void> {
  return invoke('copy_image_to_clipboard', { imageId })
}

export function copyOrderNumberToClipboard(orderNumber: string): Promise<void> {
  return invoke('copy_order_number', { orderNumber })
}

export function makePage(imageId: string, templateId: string): Promise<void> {
  return invoke('make_page', { imageId, templateId })
}

export function cutoutImageBytes(dataB64: string, removeWatermark = false): Promise<{ pngB64: string; cached: boolean }> {
  return invoke('cutout_image_bytes', { dataB64, removeWatermark })
}

export function getCloudConfig(): Promise<CloudConfig> {
  return invoke('get_cloud_config')
}

export function saveCloudConfig(config: CloudConfig): Promise<void> {
  return invoke('save_cloud_config', { config })
}

export function cloudTest(config: CloudConfig): Promise<string> {
  return invoke('cloud_test', { config })
}

export function cloudSyncNow(): Promise<CloudNotice[]> {
  return invoke('cloud_sync_now')
}

export function cloudBackfill(): Promise<number> {
  return invoke('cloud_backfill')
}

export function getMysqlConfig(): Promise<MysqlConfig> {
  return invoke('get_mysql_config')
}

export function saveMysqlConfig(config: MysqlConfig): Promise<void> {
  return invoke('save_mysql_config', { config })
}

export function mysqlTest(config: MysqlConfig): Promise<string> {
  return invoke('mysql_test', { config })
}

export function mysqlSyncNow(activeOrder: string | null): Promise<WorkflowResult> {
  return invoke('mysql_sync_now', { activeOrder })
}

export function getQiniuSettings(): Promise<QiniuSettings> {
  return invoke('get_qiniu_settings')
}

export function testQiniuSettings(apiUrl: string, token?: string): Promise<QiniuDevice & { maxFileBytes: number }> {
  return invoke('test_qiniu_settings', { apiUrl, token })
}

export function saveQiniuSettings(settings: QiniuSettingsInput): Promise<QiniuSettings> {
  return invoke('save_qiniu_settings', { settings })
}

export function getQiniuStatus(): Promise<QiniuStatus> {
  return invoke('get_qiniu_status')
}

export function qiniuSyncNow(): Promise<number> {
  return invoke('qiniu_sync_now')
}

export function qiniuRetryFailed(): Promise<void> {
  return invoke('qiniu_retry_failed')
}

export function getCutoutConfig(): Promise<CutoutConfig> {
  return invoke('get_cutout_config')
}

export function saveCutoutConfig(config: CutoutConfig): Promise<void> {
  return invoke('save_cutout_config', { config })
}

export function saveProduction(
  orderNumber: string | null,
  dataB64: string,
  fileName: string,
  imageId: string | null,
): Promise<Production> {
  return invoke('save_production', { orderNumber, dataB64, fileName, imageId })
}

export function listProductions(orderNumber: string): Promise<Production[]> {
  return invoke('list_productions', { orderNumber })
}

export function openPath(path: string): Promise<void> {
  return invoke('open_path', { path })
}

export function saveOrderImage(imageId: string): Promise<string | null> {
  return invoke('save_order_image', { imageId })
}

export function onCloudImported(
  handler: (event: { payload: CloudNotice }) => void,
): Promise<() => void> {
  return listen<CloudNotice>('paidan:cloud-imported', e => handler({ payload: e.payload }))
}

export function assetUrl(filePath: string): string {
  return convertFileSrc(filePath)
}

export function onIngested(handler: (event: PaidanEvent) => void): Promise<() => void> {
  return listen<PaidanEvent>('paidan:ingested', e => handler(e.payload))
}

export function onFailed(handler: (event: PaidanEvent) => void): Promise<() => void> {
  return listen<PaidanEvent>('paidan:failed', e => handler(e.payload))
}

export function workflowSettings(): Promise<WorkflowSettings> {
  return invoke('workflow_settings')
}

export function markQuickStartSeen(): Promise<void> {
  return invoke('workflow_mark_quick_start_seen')
}

export function workflowSetRole(role: WorkflowRole): Promise<WorkflowSettings> {
  return invoke('workflow_set_role', { role })
}

export function workflowSetDeviceName(name: string): Promise<WorkflowSettings> {
  return invoke('workflow_set_device_name', { name })
}

export function workflowSetAutoSync(enabled: boolean, pollSeconds?: number): Promise<WorkflowSettings> {
  return invoke('workflow_set_auto_sync', { enabled, pollSeconds })
}

export function workflowOrders(): Promise<WorkflowOrder[]> {
  return invoke('workflow_orders')
}

export function workflowClaimOrder(orderNumber: string, force?: boolean): Promise<ClaimResponse> {
  return invoke('workflow_claim_order', { orderNumber, force })
}

export function workflowReleaseOrder(orderNumber: string, force?: boolean): Promise<void> {
  return invoke('workflow_release_order', { orderNumber, force })
}

export function workflowReopen(orderNumber: string): Promise<void> {
  return invoke('workflow_reopen', { orderNumber })
}

export function workflowDownloadProduction(productionId: string): Promise<Production> {
  return invoke('workflow_download_production', { productionId })
}

export function workflowDownloadImage(imageId: string): Promise<OrderImage> {
  return invoke('workflow_download_image', { imageId })
}

export function onWorkflowChanged(handler: (outcome: WorkflowResult) => void): Promise<() => void> {
  return listen<WorkflowResult>('workflow:changed', e => handler(e.payload))
}

export function workflowUpload(orderNumbers: string[], unpublishedOnly = false): Promise<WorkflowResult> {
  return invoke('workflow_upload', { orderNumbers, unpublishedOnly })
}

export function workflowSync(activeOrder: string | null): Promise<WorkflowResult> {
  return invoke('workflow_sync', { activeOrder })
}

export function workflowFinish(orderNumber: string): Promise<WorkflowResult> {
  return invoke('workflow_finish', { orderNumber })
}

export function workflowResolveConflict(
  reference: string,
  localVersion: string | null,
  activeOrder: string | null,
): Promise<void> {
  return invoke('workflow_resolve_conflict', { reference, localVersion, activeOrder })
}

export function workflowSetLayout(orderNumber: string, number: string): Promise<void> {
  return invoke('workflow_set_layout', { orderNumber, number })
}

export function saveTemplate(input: TemplateDraft & { code: string; name: string }): Promise<TemplateInfo> {
  return invoke('save_template', { input })
}

export function editSavedTemplate(input: TemplateDraft & { id: string; name: string }): Promise<TemplateInfo> {
  return invoke('edit_saved_template', { input })
}

export function getTemplate(id: string): Promise<SavedTemplate | null> {
  return invoke('get_template', { id })
}

export function updateTemplate(id: string, name: string, enabled: boolean): Promise<TemplateInfo> {
  return invoke('update_template', { id, name, enabled })
}

export function publishTemplate(id: string): Promise<void> {
  return invoke('publish_template', { id })
}

export function restoreSharedTemplate(id: string): Promise<void> {
  return invoke('restore_shared_template', { id })
}

export function syncTemplates(): Promise<{ updated: number; errors: string[] }> {
  return invoke('sync_templates')
}

export function getOrderFilesSettings(): Promise<OrderFilesSettings> {
  return invoke('order_files_settings')
}

export function saveOrderFilesSettings(syncDir: string, autoSync: boolean): Promise<OrderFilesSettings> {
  return invoke('order_files_save_settings', { syncDir, autoSync })
}

export function pickOrderFilesSyncDir(): Promise<string | null> {
  return invoke('order_files_pick_sync_dir')
}

export function searchOrderFiles(query: string, limit = 40): Promise<OrderFilesSearchResult> {
  return invoke('order_files_search', { query, limit })
}

export function fetchOrderFilePreview(id: string): Promise<string> {
  return invoke('order_files_fetch_preview', { id })
}

export function copyOrderFileImage(id: string): Promise<void> {
  return invoke('order_files_copy_image', { id })
}

export function saveOrderFileAs(id: string): Promise<string | null> {
  return invoke('order_files_save_as', { id })
}

export function saveOrderFilesToFolder(orderNumber: string): Promise<OrderFilesBatchSaveResult | null> {
  return invoke('order_files_save_order_to_folder', { orderNumber })
}

export function syncOrderFilesFolder(dir?: string): Promise<OrderFilesSyncResult> {
  return invoke('order_files_sync_folder', { dir: dir ?? null })
}

export function pickAndUploadOrderFiles(orderNumber?: string): Promise<OrderFilesSyncResult | null> {
  return invoke('order_files_pick_and_upload', { orderNumber: orderNumber ?? null })
}

export function deleteOrderFile(id: string): Promise<boolean> {
  return invoke('order_files_delete', { id })
}

export function onOrderFilesSynced(handler: (result: OrderFilesSyncResult) => void): Promise<() => void> {
  return listen<OrderFilesSyncResult>('order-files:synced', e => handler(e.payload))
}
