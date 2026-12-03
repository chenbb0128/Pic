import { createRenderer, createSSRApp, ssrContextKey } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
})
