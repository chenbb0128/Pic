import { createRenderer, ssrContextKey } from 'vue'
import { createMemoryHistory } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import OrderFilesPage from './OrderFilesPage.vue'
import { createAppRouter } from '../router'

const renderer = createRenderer<object, object>({
  patchProp() {},
  insert() {},
  remove() {},
  setText() {},
  setElementText() {},
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  parentNode: () => null,
  nextSibling: () => null,
})

function mountPage() {
  const app = renderer.createApp({ ...OrderFilesPage, render: () => null })
  app.provide(ssrContextKey, {})
  const vm = app.mount({})
  const state = (vm.$ as unknown as { setupState: Record<string, any> }).setupState
  return { state, cleanup: () => app.unmount() }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('OrderFilesPage', () => {
  it('registers /order-files route and loads, filters, and searches orders by number', async () => {
    expect(createAppRouter(createMemoryHistory()).resolve('/order-files').name).toBe('order-files')

    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          code: 0,
          message: 'success',
          data: {
            query: '110508',
            totalOrders: 1,
            totalFiles: 2,
            orders: [
              {
                orderNumber: '261222-467958505110508',
                batchDate: '2026-12-23',
                latestVersion: 2,
                updatedAt: '2026-12-23T08:00:00Z',
                files: [
                  {
                    id: '1'.repeat(32),
                    orderNumber: '261222-467958505110508',
                    batchDate: '2026-12-23',
                    kind: 'preview',
                    versionNo: 2,
                    versionLabel: '第二版',
                    fileName: '261222-467958505110508_第二版_效果图.jpg',
                    mime: 'image/jpeg',
                    byteLength: 984244,
                    sha256: 'a'.repeat(64),
                    createdAt: '2026-12-23T08:00:00Z',
                    previewUrl: 'https://cdn.example.com/preview.jpg',
                    downloadUrl: 'https://cdn.example.com/preview.jpg?attname=preview.jpg',
                  },
                  {
                    id: '2'.repeat(32),
                    orderNumber: '261222-467958505110508',
                    batchDate: '2026-12-23',
                    kind: 'final',
                    versionNo: 2,
                    versionLabel: '第二版',
                    fileName: '261222-467958505110508_第二版_最终打印图.png',
                    mime: 'image/png',
                    byteLength: 5675507,
                    sha256: 'b'.repeat(64),
                    createdAt: '2026-12-23T08:01:00Z',
                    previewUrl: 'https://cdn.example.com/final.png',
                    downloadUrl: 'https://cdn.example.com/final.png?attname=final.png',
                  },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { state, cleanup } = mountPage()
    try {
      await state.runSearch('110508')
      expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/order-files?q=110508&limit=40', { cache: 'no-store' })
      expect(state.orders).toHaveLength(1)
      expect(state.orders[0].orderNumber).toBe('261222-467958505110508')
      expect(state.filteredOrders[0].files).toHaveLength(2)

      state.kindFilter = 'final'
      expect(state.filteredOrders[0].files).toHaveLength(1)
      expect(state.filteredOrders[0].files[0].fileName).toContain('最终打印图')
    } finally {
      cleanup()
    }
  })
})
