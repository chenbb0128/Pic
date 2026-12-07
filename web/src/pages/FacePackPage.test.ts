import { createRenderer, createSSRApp, ssrContextKey } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppRouter } from '../router'
import * as studioImage from '../services/studioImage'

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

async function getPage() {
  const route = createAppRouter(createMemoryHistory()).resolve('/tools/face-pack')
  expect(route.matched).toHaveLength(1)
  expect(route.name).toBe('face-pack')
  const loader = route.matched[0]!.components!.default as () => Promise<{ default: any }>
  return (await loader()).default
}

async function renderPage(password?: string) {
  const Page = await getPage()
  return renderToString(
    createSSRApp({
      ...Page,
      async setup(props: any, context: any) {
        const state = Page.setup(props, context)
        if (password !== undefined) {
          state.password.value = password
          await state.unlock()
        }
        return state
      },
    }),
  )
}

describe('face-pack studio route and access control', () => {
  beforeEach(() => {
    const records = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => {
        records.set(key, value)
      },
      removeItem: (key: string) => {
        records.delete(key)
      },
    })
    let authenticated = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, options: RequestInit = {}) => {
        if (path === '/api/v1/tool-session') {
          authenticated = JSON.parse(String(options.body)).password === '87654321'
          return new Response(
            JSON.stringify(
              authenticated
                ? { code: 0, data: { username: 'staff' } }
                : { code: 401, message: '密码错误，请重新输入。' },
            ),
            { status: authenticated ? 200 : 401 },
          )
        }
        if (path === '/api/v1/session') {
          return new Response(
            JSON.stringify(
              authenticated ? { code: 0, data: { username: 'staff' } } : { code: 401, message: '访问已过期' },
            ),
            { status: authenticated ? 200 : 401 },
          )
        }
        throw new Error('Unexpected request: ' + path)
      }),
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows the password gate and hides the editor canvas before unlocking', async () => {
    const html = await renderPage()
    expect(html).toContain('type="password"')
    expect(html).toContain('萌娃头套 · 一键套脸排版')
    expect(html).not.toContain('导出高清透明 PNG')
  })

  it('rejects an incorrect password without unlocking the studio', async () => {
    const html = await renderPage('wrong-pass')
    expect(html).toContain('密码错误')
    expect(html).toContain('aria-invalid="true"')
    expect(html).not.toContain('导出高清透明 PNG')
  })

  it('unlocks the studio after backend password verification and restores session on return', async () => {
    const Page = await getPage()
    const mountPage = () => {
      const app = renderer.createApp({ ...Page, render: () => null })
      app.provide(ssrContextKey, {})
      const vm = app.mount({})
      return { app, state: (vm.$ as unknown as { setupState: Record<string, any> }).setupState }
    }

    const first = mountPage()
    try {
      await vi.waitFor(() => expect(first.state.checkingAccess).toBe(false))
      expect(first.state.unlocked).toBe(false)
      first.state.password = '87654321'
      await first.state.unlock()
      expect(first.state.unlocked).toBe(true)
      expect(first.state.password).toBe('')
    } finally {
      first.app.unmount()
    }

    const returned = mountPage()
    try {
      await vi.waitFor(() => expect(returned.state.unlocked).toBe(true))
    } finally {
      returned.app.unmount()
    }
  })

  it('supports direct drag-and-drop onto page/canvas and full reset of anchor, sliders, and slot overrides', async () => {
    const loadSpy = vi.spyOn(studioImage, 'loadLocalImage').mockImplementation(async (file: File) => ({
      id: `img-${file.name}`,
      name: file.name,
      url: `blob:${file.name}`,
      image: { naturalWidth: 600, naturalHeight: 600 } as HTMLImageElement,
      width: 600,
      height: 600,
    }))

    const Page = await getPage()
    const app = renderer.createApp({ ...Page, render: () => null })
    app.provide(ssrContextKey, {})
    const vm = app.mount({})
    const state = (vm.$ as unknown as { setupState: Record<string, any> }).setupState

    try {
      await vi.waitFor(() => expect(state.checkingAccess).toBe(false))
      state.password = '87654321'
      await state.unlock()

      // 1. First drop onto canvas (even when hovering a slot) fills primary photo for all 11 slots
      state.draggingDropSlotId = 'r2c1-red-apple'
      const firstFile = new File(['a'], 'main.png', { type: 'image/png' })
      await state.onCanvasDrop({
        preventDefault() {},
        stopPropagation() {},
        dataTransfer: { files: [firstFile] },
      })
      expect(state.primaryEntry?.photo.name).toBe('main.png')
      expect(Object.keys(state.slotEntries)).toHaveLength(0)

      // 2. Subsequent drop onto a specific slot replaces ONLY that slot
      state.draggingDropSlotId = 'r2c1-red-apple'
      const secondFile = new File(['b'], 'smile.png', { type: 'image/png' })
      await state.onCanvasDrop({
        preventDefault() {},
        stopPropagation() {},
        dataTransfer: { files: [secondFile] },
      })
      expect(state.slotEntries['r2c1-red-apple']?.photo.name).toBe('smile.png')
      expect(state.primaryEntry?.photo.name).toBe('main.png')

      // 3. Modify primary red anchor, global sliders, and per-slot override, then call resetAllOverrides()
      const origCx = state.primaryEntry.initialAnchor.cx
      const origCy = state.primaryEntry.initialAnchor.cy
      state.primaryEntry.anchor.cx = 0.8
      state.primaryEntry.anchor.cy = 0.2
      state.primaryEntry.anchor.angleDeg = 18
      state.globalAdjust.scale = 1.45
      state.lightingStrength = 120
      state.blushStrength = 85
      state.slotOverrides['r1c2-gingerbread'] = { scale: 1.5, dx: 0.2, dy: -0.2, rotationDeg: 12 }

      state.resetAllOverrides()

      expect(state.primaryEntry.anchor.cx).toBe(origCx)
      expect(state.primaryEntry.anchor.cy).toBe(origCy)
      expect(state.primaryEntry.anchor.angleDeg).toBe(0)
      expect(state.globalAdjust.scale).toBe(1)
      expect(state.lightingStrength).toBe(15)
      expect(state.blushStrength).toBe(30)
      expect(state.slotOverrides['r1c2-gingerbread'].scale).toBe(1)
      expect(Object.keys(state.slotEntries)).toHaveLength(0)
      expect(state.selectedSlotId).toBeNull()

      // 4. Clear all photos completely
      await state.clearAllPhotosAndReset()
      expect(state.primaryEntry).toBeNull()
    } finally {
      loadSpy.mockRestore()
      app.unmount()
    }
  })
})
