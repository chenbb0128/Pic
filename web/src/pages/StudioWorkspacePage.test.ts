import { createRenderer, createSSRApp, h, nextTick, ssrContextKey } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it, vi } from 'vitest'
import Workspace from './StudioWorkspacePage.vue'
import * as studioImage from '../services/studioImage'
import { composeFooterText } from '../services/studioNumbering'

// Exercise the actual page handlers without rendering a browser canvas.
const renderer = createRenderer<object, object>({
  patchProp() {}, insert() {}, remove() {}, setText() {}, setElementText() {},
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  parentNode: () => null, nextSibling: () => null,
})

describe('overflow artboards', () => {
  it('confirms tool navigation only when leaving an edited workspace and preserves edits on cancel', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('window', { confirm })
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/workspace', component: { ...Workspace, render: () => null } },
      { path: '/cutout', component: { render: () => null } },
    ] })
    const app = renderer.createApp({ render: () => h(RouterView) })
    app.provide(ssrContextKey, {})
    await router.push('/workspace')
    app.use(router)
    app.mount({})
    try {
      await router.push('/cutout')
      expect(confirm).not.toHaveBeenCalled()
      await router.push('/workspace')
      await nextTick()
      const vm = router.currentRoute.value.matched[0]!.instances.default!
      const state = (vm.$ as unknown as { setupState: Record<string, any> }).setupState
      state.footerText = '订单A'
      await router.push('/workspace')
      expect(confirm).not.toHaveBeenCalled()
      await router.push('/cutout')
      expect(confirm).toHaveBeenCalledTimes(1)
      expect(router.currentRoute.value.path).toBe('/workspace')
      expect(state.footerText).toBe('订单A')
      state.footerText = ''
      state.assets = [{ id: 'a', widthMm: 20, heightMm: 20, quantity: 1, selected: true, rotationDeg: 0 }]
      state.resetLayout()
      const placements = [...state.placements]
      expect(placements).toHaveLength(1)
      await router.push('/cutout')
      expect(router.currentRoute.value.path).toBe('/workspace')
      expect(state.placements).toEqual(placements)
      confirm.mockReturnValue(true)
      await router.push('/cutout')
      expect(confirm).toHaveBeenCalledTimes(3)
      expect(router.currentRoute.value.path).toBe('/cutout')
    } finally { app.unmount(); vi.unstubAllGlobals() }
  })

  function footerContext() {
    return { clearRect() {}, save() {}, restore() {}, rotate() {}, translate: vi.fn(), drawImage: vi.fn(),
      beginPath() {}, rect: vi.fn(), clip() {}, measureText: () => ({ width: 50 }), fillText: vi.fn(),
      fillRect() {}, strokeRect() {}, setLineDash() {} }
  }

  it('底部编号：默认可选填，留空时按纸张尺寸输出', async () => {
    const app = createSSRApp(Workspace)
    app.component('RouterLink', { render: () => null })
    const html = await renderToString(app)
    expect(html.match(/<input[^>]*aria-label="启用底部编号"[^>]*>/)?.[0]).toContain('checked')
    expect(html.match(/<input[^>]*aria-label="底部编号"[^>]*>/)?.[0]).not.toContain('required')
    for (const label of ['总张数', '当前张数']) {
      const field = html.match(new RegExp(`<input[^>]*aria-label="${label}"[^>]*>`))?.[0]
      expect(field).toContain('type="number"')
      expect(field).toContain('value="1"')
    }
    expect(html).toMatch(/<select[^>]*aria-label="编号前缀"[^>]*>/)
    for (const prefix of ['ch', 'yy', 'x']) expect(html).toMatch(new RegExp(`<option value="${prefix}"[^>]*>${prefix}</option>`))
    expect(html).toContain('复制编号')
    expect(html).not.toContain('含编号输出')
    const sidebar = html.match(/<aside\b[\s\S]*?<\/aside>/)![0]
    expect(sidebar).not.toContain('aria-label="底部编号"')
    const toolbar = html.match(/<div\b[^>]*aria-label="画板工具栏"[\s\S]*?(?=<div[^>]*aria-label="画布区域")/)![0]
    expect(toolbar).toContain('aria-label="底部编号"')
    expect(toolbar).toContain('复制编号')
  })

  it('底部编号：复制编号和下单文案均不清空，分块导出绘制编号，编码失败保留输入', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const written: string[] = []
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => { written.push(text) } } })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    const context = footerContext()
    const output: number[][] = []
    const png = vi.spyOn(studioImage, 'tiledCanvasPng').mockImplementation(async (width, height, _dpi, draw) => {
      output.push([width, height]); draw(context as unknown as CanvasRenderingContext2D, width, height)
      return new Blob(['png'])
    })
    const download = vi.spyOn(studioImage, 'downloadBlob').mockImplementation(() => {})
    try {
      state.assets = [{ ...asset('one', 1), ratioLocked: false }]
      state.resetLayout()
      state.numberingEnabled = true
      state.footerText = '订单A'
      state.preset = 'A4'
      state.dpi = 1000
      await nextTick()
      await state.copyFooterNumber()
      expect(written).toEqual([composeFooterText('ch', '订单A')])
      expect(state.footerText).toBe('订单A')
      await state.generate()
      expect(output).toEqual([[11654, 8268]])
      expect(context.fillText.mock.calls.some(call => call[0] === composeFooterText('ch', '订单A'))).toBe(true)
      await state.copyOrDownload()
      expect(state.footerText).toBe('订单A')
      expect(state.orderCopied).toBe(true)
      expect(download).not.toHaveBeenCalled()
      state.downloadOnly()
      await nextTick()
      expect(state.footerText).toBe('')
      expect(state.generated).not.toBeNull()
      state.footerText = '订单B'
      png.mockRejectedValueOnce(new Error('编码失败'))
      await state.generate()
      expect(state.status).toContain('编码失败')
      expect(state.footerText).toBe('订单B')
      expect(state.generated).toBeNull()
    } finally { png.mockRestore(); download.mockRestore(); cleanup(); vi.unstubAllGlobals() }
  })

  it('底部编号：每个画板独立保存，增加输出高度但不触发重排，新建画板不复制编号', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('one', 5)]
      state.resetLayout()
      await nextTick()
      const before = JSON.stringify(state.placements)
      state.numberingEnabled = true
      state.footerText = '订单A'
      await nextTick()
      expect(state.paper).toMatchObject({ widthMm: 108, heightMm: 108 })
      expect(state.outputPaper).toEqual({ widthMm: 108, heightMm: 111 })
      expect(state.previewHeight).toBe(1233)
      expect(state.dpiInfo.height).toBe(2622)
      expect(state.layoutPending).toBe(false)
      expect(JSON.stringify(state.placements)).toBe(before)
      state.createRemainingBoard()
      await nextTick()
      expect(state.numberingEnabled).toBe(true)
      expect(state.footerText).toBe('')
      state.footerText = '订单B'
      state.numberingEnabled = false
      state.selectBoard(0)
      await nextTick()
      expect(state.footerText).toBe('订单A')
      expect(state.numberingEnabled).toBe(true)
      expect(JSON.stringify(state.placements)).toBe(before)
      state.selectBoard(1)
      await nextTick()
      expect(state.footerText).toBe('订单B')
      expect(state.outputPaper.heightMm).toBe(108)
    } finally { cleanup() }
  })

  it('底部编号：前缀 ch/yy/x 和当天日期组合进编号并随画板独立保存，非法值回退 ch', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const written: string[] = []
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => { written.push(text) } } })
    try {
      state.assets = [asset('one', 5)]
      state.resetLayout()
      state.numberingEnabled = true
      state.footerPrefix = 'yy'
      state.footerText = '0125'
      await state.copyFooterNumber()
      expect(written).toEqual([composeFooterText('yy', '0125')])
      expect(written[0]).toMatch(/^yy-\d{8}-0125$/)
      state.footerPrefix = 'x'
      await state.copyFooterNumber()
      expect(written).toEqual([composeFooterText('yy', '0125'), composeFooterText('x', '0125')])
      state.footerPrefix = 'bad' as unknown as 'ch'
      await state.copyFooterNumber()
      expect(written).toEqual([composeFooterText('yy', '0125'), composeFooterText('x', '0125'), composeFooterText('ch', '0125')])
      state.footerPrefix = 'x'
      state.createRemainingBoard()
      await nextTick()
      expect(state.footerText).toBe('')
      state.footerPrefix = 'ch'
      state.footerText = '0126'
      state.selectBoard(0)
      await nextTick()
      expect(state.footerPrefix).toBe('x')
      expect(state.footerText).toBe('0125')
      state.selectBoard(1)
      await nextTick()
      expect(state.footerPrefix).toBe('ch')
      expect(state.footerText).toBe('0126')
    } finally { cleanup(); vi.unstubAllGlobals() }
  })

  it('底部编号：总张数和当前张数拼进编号，排剩余画板自动递增当前张', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const written: string[] = []
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => { written.push(text) } } })
    const context = footerContext()
    const canvas = { width: 1080, height: 1110, getContext: () => context,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 108, height: 111 }) }
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => context }) })
    try {
      state.assets = [asset('one', 5)]
      state.resetLayout()
      state.numberingEnabled = true
      state.footerText = '0125'
      state.sheetTotal = 2
      state.sheetIndex = 1
      state.watermarkEnabled = false
      state.preview = canvas
      await nextTick()
      state.renderPreview()
      expect(context.fillText).toHaveBeenCalledWith(composeFooterText('ch', '0125', { total: 2, index: 1 }),
        expect.any(Number), expect.any(Number))
      await state.copyFooterNumber()
      expect(written).toEqual([composeFooterText('ch', '0125', { total: 2, index: 1 })])
      expect(written[0]).toMatch(/^ch-\d{8}-0125 共2张·第1张$/)
      state.createRemainingBoard()
      await nextTick()
      expect(state.footerText).toBe('')
      expect(state.sheetTotal).toBe(2)
      expect(state.sheetIndex).toBe(2)
      state.footerText = '0125'
      await state.copyFooterNumber()
      expect(written[1]).toMatch(/^ch-\d{8}-0125 共2张·第2张$/)
      state.selectBoard(0)
      await nextTick()
      expect(state.sheetIndex).toBe(1)
      expect(state.sheetTotal).toBe(2)
      expect(state.footerText).toBe('0125')
    } finally { state.preview = null; cleanup(); vi.unstubAllGlobals() }
  })

  it('底部编号：张数默认共1张第1张，排剩余自动递增并补足总张数', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const written: string[] = []
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => { written.push(text) } } })
    try {
      // Restore the fresh-page defaults the fixture cleared.
      state.sheetTotal = 1
      state.sheetIndex = 1
      state.numberingEnabled = true
      state.footerText = '0125'
      await state.copyFooterNumber()
      expect(written[0]).toMatch(/^ch-\d{8}-0125 共1张·第1张$/)
      state.assets = [asset('one', 5)]
      state.resetLayout()
      state.createRemainingBoard()
      await nextTick()
      expect(state.footerText).toBe('')
      expect(state.sheetTotal).toBe(2)
      expect(state.sheetIndex).toBe(2)
    } finally { cleanup(); vi.unstubAllGlobals() }
  })

  it('底部编号：主预览、总览、弹窗和坐标使用完整高度，编号区域不参与框选', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const context = footerContext()
    const canvas = { width: 1080, height: 1110, getContext: () => context,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 108, height: 111 }),
      setPointerCapture() {}, hasPointerCapture: () => false }
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => context }) })
    try {
      state.assets = [{ ...asset('one', 1, 20), ratioLocked: false }]
      state.resetLayout()
      await nextTick()
      state.numberingEnabled = true
      state.footerText = '订单A'
      state.watermarkEnabled = false
      state.preview = canvas
      await nextTick()
      state.renderPreview()
      expect(context.fillText).toHaveBeenCalledWith(composeFooterText('ch', '订单A'), 10, 1095)
      expect(context.drawImage).toHaveBeenLastCalledWith(state.assets[0].image, -100, -100, 200, 200)
      const thumbnail = { width: 0, height: 0, getContext: () => context }
      state.setOverviewCanvas(0, thumbnail)
      expect([thumbnail.width, thumbnail.height]).toEqual([389, 400])
      expect(context.fillText).toHaveBeenCalledWith(composeFooterText('ch', '订单A'), 389 / 108, 109.5 * 400 / 111)
      const proof = state.createProofCanvas()
      expect([proof.width, proof.height]).toEqual([1557, 1600])
      expect(context.fillText).toHaveBeenCalledWith(composeFooterText('ch', '订单A'), 1557 / 108, 109.5 * 1600 / 111)
      expect(state.pointMm({ clientX: 10, clientY: 100 }, canvas)).toEqual({ xMm: 10, yMm: 100 })
      state.onPointerDown({ button: 0, clientX: 10, clientY: 110, pointerId: 1, preventDefault() {} })
      expect(state.boxSelection).toBeNull()
    } finally { state.preview = null; cleanup(); vi.unstubAllGlobals() }
  })

  it('横向编号：预览、总览和弹窗在右侧加宽，保持图片尺寸及坐标，编号区不参与框选', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const context = footerContext()
    const canvas = { width: 2130, height: 1440, getContext: () => context,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 213, height: 144 }),
      setPointerCapture() {}, hasPointerCapture: () => false }
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => context }) })
    try {
      state.assets = [{ ...asset('one', 1, 20), ratioLocked: false }]
      state.customWidth = 210
      state.customHeight = 144
      state.orientation = 'landscape'
      state.resetLayout()
      state.numberingEnabled = true
      state.footerText = '横向订单'
      state.watermarkEnabled = false
      await nextTick()
      const before = JSON.stringify(state.placements)
      expect(state.outputPaper).toEqual({ widthMm: 213, heightMm: 144 })
      state.preview = canvas
      state.renderPreview()
      expect(context.rect).toHaveBeenLastCalledWith(2100, 0, 30, 1440)
      expect(context.drawImage).toHaveBeenLastCalledWith(state.assets[0].image, -100, -100, 200, 200)
      expect(state.pointMm({ clientX: 100, clientY: 100 }, canvas)).toEqual({ xMm: 100, yMm: 100 })
      const thumbnail = { width: 0, height: 0, getContext: () => context }
      state.setOverviewCanvas(0, thumbnail)
      expect([thumbnail.width, thumbnail.height]).toEqual([400, 270])
      const proof = state.createProofCanvas()
      expect([proof.width, proof.height]).toEqual([1600, 1082])
      state.onPointerDown({ button: 0, clientX: 212, clientY: 10, pointerId: 1, preventDefault() {} })
      expect(state.boxSelection).toBeNull()
      expect(JSON.stringify(state.placements)).toBe(before)
      state.numberingEnabled = false
      expect(state.outputPaper).toEqual({ widthMm: 210, heightMm: 144 })
    } finally { state.preview = null; cleanup(); vi.unstubAllGlobals() }
  })

  it('底部编号：空白编号可按原纸张尺寸预览、生成和批量下载', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const context = footerContext()
    const sizes: number[][] = []
    const png = vi.spyOn(studioImage, 'canvasPng').mockImplementation(async canvas => {
      sizes.push([canvas.width, canvas.height])
      return new Blob(['png'])
    })
    const download = vi.spyOn(studioImage, 'downloadBlob').mockImplementation(() => {})
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => context }) })
    try {
      state.setPaperMargin({ target: { valueAsNumber: 0 } })
      state.assets = [asset('one', 2, 108)]
      state.resetLayout()
      state.numberingEnabled = true
      state.footerText = '   '
      state.dpi = 254
      state.watermarkEnabled = false
      await state.generate()
      expect(state.generated).not.toBeNull()
      expect(state.createProofCanvas()).toMatchObject({ width: 1600, height: 1600 })
      expect(context.fillText).not.toHaveBeenCalled()
      state.createRemainingBoard()
      state.footerText = '002'
      await state.exportAllBoards()
      expect(sizes).toEqual([[1080, 1080], [1080, 1080], [1080, 1110]])
      expect(download).toHaveBeenCalledTimes(2)
      state.setPaperMargin({ target: { valueAsNumber: 6 } })
      state.selectBoard(0)
      expect(state.marginMm).toBe(0)
      await state.exportAllBoards()
      expect(state.status).toContain('画板 2 的图案超出 6mm 留边')
      expect(download).toHaveBeenCalledTimes(2)
    } finally { png.mockRestore(); download.mockRestore(); cleanup(); vi.unstubAllGlobals() }
  })

  it.each(['balanced', 'compact', 'custom', 'smart', 'neat'])('零边距允许 %s 排入整纸大小的图案', mode => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.mode = mode
      state.assets = [asset('edge', 1, 108)]
      state.resetLayout()
      expect(state.placements).toHaveLength(0)
      state.marginMm = 0
      state.resetLayout()
      expect(state.placements).toEqual([{ itemId: 'edge', xMm: 0, yMm: 0, widthMm: 108, heightMm: 108 }])
      expect(state.paperMarginError).toBe('')
    } finally { cleanup() }
  })

  it('底部编号：生成和水印下载保留编号，正式下载后清空且成品可重复下载', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const context = footerContext()
    const sizes: number[][] = []
    const png = vi.spyOn(studioImage, 'canvasPng').mockImplementation(async canvas => {
      sizes.push([canvas.width, canvas.height]); return new Blob(['png'])
    })
    const download = vi.spyOn(studioImage, 'downloadBlob').mockImplementation(() => {})
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => context }) })
    try {
      state.assets = [{ ...asset('one', 1), ratioLocked: false }]
      state.resetLayout()
      state.numberingEnabled = true
      state.footerText = '订单A'
      state.dpi = 254
      await nextTick()
      await state.generate()
      expect(sizes[0]).toEqual([1080, 1110])
      expect(state.footerText).toBe('订单A')
      expect(state.generated).not.toBeNull()
      const url = state.generated.url
      await state.downloadWatermarkedPreview()
      expect(state.footerText).toBe('订单A')
      download.mockImplementationOnce(() => { throw new Error('下载失败') })
      expect(() => state.downloadOnly()).toThrow('下载失败')
      expect(state.footerText).toBe('订单A')
      state.orderCopied = true
      await state.copyOrDownload()
      await nextTick()
      expect(state.footerText).toBe('')
      expect(state.generated.url).toBe(url)
      state.downloadOnly()
      expect(download).toHaveBeenLastCalledWith(url, state.generated.name)
      state.footerText = '订单B'
      await nextTick()
      expect(state.generated).toBeNull()
    } finally { png.mockRestore(); download.mockRestore(); cleanup(); vi.unstubAllGlobals() }
  })

  it('底部编号：批量下载按各画板编号和高度绘制，只清空下载成功的画板', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const context = footerContext()
    const output: { width: number; height: number; text: string }[] = []
    const png = vi.spyOn(studioImage, 'canvasPng').mockImplementation(async canvas => {
      // The second-to-last fillText is the number; the usage note follows it on the same strip.
      const calls = context.fillText.mock.calls
      output.push({ width: canvas.width, height: canvas.height, text: calls[calls.length - 2]![0] })
      return new Blob(['png'])
    })
    const download = vi.spyOn(studioImage, 'downloadBlob').mockImplementation(() => {})
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => context }) })
    try {
      state.assets = [{ ...asset('one', 5), ratioLocked: false }]
      state.resetLayout()
      state.numberingEnabled = true
      state.footerText = '订单A'
      state.dpi = 254
      state.createRemainingBoard()
      state.footerText = '订单B'
      state.dpi = 127
      await nextTick()
      download.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('下载失败') })
      await state.exportAllBoards()
      expect(output).toEqual([{ width: 1080, height: 1110, text: composeFooterText('ch', '订单A') }, { width: 540, height: 555, text: composeFooterText('ch', '订单B') }])
      expect(state.boards[0].footerText).toBe('')
      expect(state.footerText).toBe('订单B')
      expect(state.status).toContain('1/2')
      state.boards = state.boards.map((board: any) => board ? { ...board, footerText: '订单A2' } : board)
      await state.exportAllBoards()
      expect(state.footerText).toBe('')
      expect(state.boards[0].footerText).toBe('')
      expect(state.activeBoardIndex).toBe(1)
    } finally { png.mockRestore(); download.mockRestore(); cleanup(); vi.unstubAllGlobals() }
  })

  it('混合画板编号：批量导出分别使用竖向底部和横向右侧编号区', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const context = footerContext()
    const output: number[][] = []
    const png = vi.spyOn(studioImage, 'canvasPng').mockImplementation(async canvas => {
      output.push([canvas.width, canvas.height]); return new Blob(['png'])
    })
    const download = vi.spyOn(studioImage, 'downloadBlob').mockImplementation(() => {})
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => context }) })
    try {
      state.assets = [asset('one', 8)]
      state.customWidth = 108
      state.customHeight = 144
      state.orientation = 'portrait'
      state.numberingEnabled = true
      state.footerText = '竖向订单'
      state.dpi = 254
      state.resetLayout()
      await nextTick()
      state.createRemainingBoard()
      state.customWidth = 210
      state.customHeight = 144
      state.orientation = 'landscape'
      state.footerText = '横向订单'
      state.resetLayout()
      await nextTick()
      await state.exportAllBoards()
      expect(output).toEqual([[1080, 1470], [2130, 1440]])
      expect(context.rect).toHaveBeenLastCalledWith(2100, 0, 30, 1440)
      expect(state.footerText).toBe('')
      expect(state.boards[0].footerText).toBe('')
    } finally { png.mockRestore(); download.mockRestore(); cleanup(); vi.unstubAllGlobals() }
  })

  it('preview tools: appends Shift-box selections and clears only canvas selection with Esc outside editors and dialogs', () => {
    const { state, asset, cleanup } = mountWorkspace()
    const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 108, height: 108 }),
      setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, getContext: () => null }
    const event = (x: number, y: number, shiftKey = false) => ({ clientX: x, clientY: y, pointerId: 1,
      button: 0, isPrimary: true, shiftKey, type: 'pointerup', preventDefault() {} })
    let modal = false
    vi.stubGlobal('document', { querySelector: () => modal ? {} : null })
    try {
      state.assets = [asset('one', 3, 10)]
      state.resetLayout()
      state.manualPlacements = [10, 40, 75].map(xMm => ({ itemId: 'one', xMm, yMm: 10, widthMm: 10, heightMm: 10 }))
      state.preview = canvas
      state.selectedPlacementIndices = [0]
      state.onPointerDown(event(35, 5, true))
      state.onPointerEnd(event(55, 25))
      expect(state.selectedPlacementIndices).toEqual([0, 1])
      const before = JSON.stringify(state.placements)
      const key = { key: 'Escape', preventDefault: vi.fn(), target: { closest: () => null } }
      state.onWorkspaceKeydown({ ...key, target: { closest: () => ({}) } })
      expect(state.selectedPlacementIndices).toEqual([0, 1])
      modal = true
      state.onWorkspaceKeydown(key)
      expect(state.selectedPlacementIndices).toEqual([0, 1])
      modal = false
      state.onWorkspaceKeydown(key)
      expect(state.selectedPlacementIndices).toEqual([])
      expect(state.assets[0].selected).toBe(true)
      expect(JSON.stringify(state.placements)).toBe(before)
    } finally { state.preview = null; cleanup(); vi.unstubAllGlobals() }
  })

  it('preview tools: watermarks current and overview previews without watermarking print rendering or rearranging images', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const context = { clearRect() {}, save() {}, restore() {}, rotate() {}, translate() {}, drawImage() {},
      setLineDash() {}, strokeRect() {}, fillRect() {}, fillText: vi.fn() }
    const canvas = { width: 600, height: 600, getContext: () => context }
    try {
      state.assets = [asset('one', 1, 20)]
      state.resetLayout()
      state.preview = canvas
      state.watermarkText = '测试水印'
      const before = JSON.stringify(state.placements)
      state.renderPreview()
      expect(context.fillText).toHaveBeenCalledWith('测试水印', 0, 0)
      context.fillText.mockClear()
      state.setOverviewCanvas(0, canvas)
      expect(context.fillText).toHaveBeenCalledWith('测试水印', 0, 0)
      context.fillText.mockClear()
      state.render(context, 1200, 1200, false)
      expect(context.fillText).not.toHaveBeenCalled()
      state.watermarkEnabled = false
      await nextTick()
      context.fillText.mockClear()
      state.renderPreview()
      state.renderOverviewBoard(0)
      expect(context.fillText).not.toHaveBeenCalled()
      expect(JSON.stringify(state.placements)).toBe(before)
    } finally { state.preview = null; cleanup() }
  })

  it('preview tools: creates an isolated guide-free preview and a white-backed watermarked proof without changing print exports', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const context = { clearRect() {}, save() {}, restore() {}, rotate() {}, translate() {}, drawImage() {},
      fillRect: vi.fn(), strokeRect: vi.fn(), fillText: vi.fn() }
    const canvases: any[] = []
    vi.stubGlobal('document', { createElement: () => {
      const canvas = { width: 0, height: 0, getContext: () => context, toDataURL: () => 'data:image/png;base64,cHJvb2Y=' }
      canvases.push(canvas); return canvas
    } })
    const png = vi.spyOn(studioImage, 'canvasPng').mockResolvedValue(new Blob(['proof'], { type: 'image/png' }))
    const download = vi.spyOn(studioImage, 'downloadBlob').mockImplementation(() => {})
    try {
      state.assets = [asset('one', 1, 20)]
      state.resetLayout()
      state.selectedPlacementIndices = [0]
      await nextTick()
      const print = { url: 'blob:print', name: 'print.png', size: 100 }
      state.generated = print
      const before = JSON.stringify(state.placements)
      state.previewDialog = { open: false, showModal: vi.fn(), close() {} }
      state.openPreviewDialog()
      expect(state.previewImage).toBe('data:image/png;base64,cHJvb2Y=')
      expect(state.previewDialog.showModal).toHaveBeenCalledOnce()
      expect(context.strokeRect).not.toHaveBeenCalled()
      expect(context.fillRect).toHaveBeenCalled()
      expect(Math.max(canvases[0].width, canvases[0].height)).toBeLessThanOrEqual(1600)
      state.watermarkEnabled = false
      await state.downloadWatermarkedPreview()
      expect(context.fillText).toHaveBeenCalled()
      expect(download).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/_画板1_水印预览\.png$/))
      expect(state.generated).toEqual(print)
      expect(state.selectedPlacementIndices).toEqual([0])
      expect(JSON.stringify(state.placements)).toBe(before)
    } finally { png.mockRestore(); download.mockRestore(); cleanup(); vi.unstubAllGlobals() }
  })

  it('keeps primary actions above the canvas and moves watermark settings into the sidebar', async () => {
    const app = createSSRApp(Workspace)
    app.component('RouterLink', { render: () => null })
    const html = await renderToString(app)
    const sidebar = html.match(/<aside\b[\s\S]*?<\/aside>/)![0]
    expect(sidebar).toContain('aria-label="预览水印设置"')
    expect(sidebar).toContain('aria-label="水印文字"')
    expect(sidebar.match(/<details[^>]*aria-label="预览水印设置"[^>]*>/)![0]).not.toMatch(/\bopen\b/)
    const toolbar = html.match(/<div\b[^>]*aria-label="画板工具栏"[\s\S]*?(?=<div[^>]*aria-label="画布区域")/)![0]
    expect(toolbar).toContain('导出 PNG')
    expect(toolbar).toContain('下载带水印预览图')
    expect(html).toContain('aria-label="适应窗口"')
    expect(html).toContain('aria-label="放大画布"')
    expect(html).toContain('aria-label="全屏画布"')
    expect(html).toContain('aria-label="画板状态"')
  })

  it('offers DPI presets without a custom DPI input and keeps 600 selected by default', async () => {
    const app = createSSRApp(Workspace)
    app.component('RouterLink', { render: () => null })
    const html = await renderToString(app)
    expect(html).toMatch(/<button[^>]*title="600 DPI"[^>]*>600<\/button>/)
    expect(html).toMatch(/<button[^>]*class="[^"]*is-active[^"]*"[^>]*title="600 DPI"[^>]*>600<\/button>/)
    expect(html).not.toContain('aria-label="自定义 DPI"')
    expect(html).toContain('id="dpi-feedback"')
  })

  it('selects A5 in portrait by default and still allows a manual landscape orientation', () => {
    const { state, cleanup } = mountWorkspace()
    try {
      state.setPaperPreset('A5')
      expect(state.orientation).toBe('portrait')
      expect(state.paper).toMatchObject({ widthMm: 144, heightMm: 210 })
      state.setOrientation('landscape')
      state.setPaperPreset('A5')
      expect(state.paper).toMatchObject({ widthMm: 210, heightMm: 144 })
      state.setPaperPreset('A4')
      expect(state.orientation).toBe('landscape')
      state.setPaperPreset('A5')
      expect(state.paper).toMatchObject({ widthMm: 144, heightMm: 210 })
    } finally { cleanup() }
  })

  it('defaults both gaps to 4mm before any settings are edited', () => {
    const app = renderer.createApp({ ...Workspace, render: () => null })
    app.provide(ssrContextKey, {})
    const vm = app.mount({})
    try {
      const state = (vm.$ as unknown as { setupState: Record<string, any> }).setupState
      expect(state.gapXmm).toBe(4)
      expect(state.gapYmm).toBe(4)
    } finally { app.unmount() }
  })

  it('accepts zero in global and per-image inputs without rearranging existing layouts', () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('one', 3, 20)]
      state.resetLayout()
      const before = JSON.stringify(state.placements)
      for (const axis of ['x', 'y']) {
        const input = { valueAsNumber: 0, value: '0' }
        state.onGapChange(axis, { target: input })
        expect(input.value).toBe('0')
        state.setAssetGap('one', axis, { target: input })
      }
      expect(state.assets[0]).toMatchObject({ gapXmm: 0, gapYmm: 0 })
      expect(state.gapXmm).toBe(0)
      expect(state.gapYmm).toBe(0)
      expect(JSON.stringify(state.placements)).toBe(before)
    } finally { cleanup() }
  })

  it.each(['balanced', 'compact', 'custom', 'smart', 'neat'])('uses zero gaps for automatic placement in %s', mode => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.mode = mode
      // Balanced mode spreads rows across its own 5mm margins; use an exact fit.
      state.customWidth = 110
      state.customHeight = 110
      state.gapXmm = 0
      state.gapYmm = 0
      state.assets = [{ ...asset('one', 25, 20), gapXmm: 0, gapYmm: 0 }]
      state.resetLayout()
      expect(state.placements.length).toBeGreaterThan(1)
      expect(state.placements.some((a: any) => state.placements.some((b: any) =>
        a !== b && Math.abs(a.yMm - b.yMm) < 1e-6 && Math.abs(a.xMm + a.widthMm - b.xMm) < 1e-6))).toBe(true)
      expect(state.patternSpacingError).toBe('')
    } finally { cleanup() }
  })

  it('allows sub-4mm resize and touching single images or locked groups but rejects overlap', () => {
    const { state, asset, cleanup } = mountWorkspace()
    const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 108, height: 108 }),
      setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, getContext: () => null }
    const event = (x: number, y: number, type = 'pointermove') => ({ clientX: x, clientY: y, pointerId: 1,
      button: 0, isPrimary: true, type, preventDefault() {} })
    try {
      state.assets = [asset('one', 1, 10), { ...asset('two', 1, 10), selected: false }]
      state.resetLayout()
      state.manualPlacements = [
        { itemId: 'one', xMm: 10, yMm: 10, widthMm: 10, heightMm: 10 },
        { itemId: 'two', xMm: 30, yMm: 10, widthMm: 10, heightMm: 10 },
      ]
      state.preview = canvas
      state.selectedPlacementIndex = 0
      state.setSelectedWidth(2.4)
      expect(state.placements[0].widthMm).toBe(24)
      state.manualPlacements = [
        { itemId: 'one', xMm: 10, yMm: 10, widthMm: 10, heightMm: 10 },
        { itemId: 'two', xMm: 30, yMm: 10, widthMm: 10, heightMm: 10 },
      ]
      for (const locked of [false, true]) {
        if (locked) state.lockSelected()
        state.onPointerDown(event(15, 15, 'pointerdown'))
        state.onPointerMove(event(22, 15))
        expect(state.placements.find((p: any) => p.itemId === 'one').xMm).toBe(17)
        state.onPointerMove(event(25, 15))
        expect(state.placements.find((p: any) => p.itemId === 'one').xMm).toBe(20)
        state.onPointerMove(event(26, 15))
        expect(state.placements.find((p: any) => p.itemId === 'one').xMm).toBe(20)
        expect(state.status).toContain('重叠')
        state.onPointerMove(event(15, 15))
        state.onPointerEnd(event(15, 15, 'pointerup'))
      }
    } finally { state.preview = null; cleanup() }
  })

  it.each([0, 3])('allows both export paths for %imm gaps without changing placements', async gap => {
    const { state, asset, cleanup } = mountWorkspace()
    const downloads: string[] = []
    const png = vi.spyOn(studioImage, 'canvasPng').mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    vi.stubGlobal('document', {
      body: { append() {} },
      createElement(tag: string) {
        if (tag === 'a') return { href: '', download: '', click() { downloads.push(this.download) }, remove() {} }
        return { width: 0, height: 0, getContext: () => ({ clearRect() {}, save() {}, restore() {}, rotate() {}, translate() {}, drawImage() {} }) }
      },
    })
    try {
      state.assets = [asset('one', 2, 10)]
      state.resetLayout()
      state.manualPlacements = [
        { itemId: 'one', xMm: 10, yMm: 10, widthMm: 10, heightMm: 10 },
        { itemId: 'one', xMm: 20 + gap, yMm: 10, widthMm: 10, heightMm: 10 },
      ]
      const before = JSON.stringify(state.placements)
      await state.generate()
      expect(state.generated.name).toMatch(/_画板1\.png$/)
      expect(JSON.stringify(state.placements)).toBe(before)
      state.boards = [state.snapshotBoard(), { ...state.snapshotBoard(), manualPlacements: [] }]
      state.selectBoard(1)
      await state.exportAllBoards()
      expect(downloads).toHaveLength(1)
      expect(downloads[0]).toMatch(/_画板1\.png$/)
      expect(JSON.stringify(state.boards[0].manualPlacements)).toBe(before)
      expect(state.exporting).toBe(false)
    } finally { png.mockRestore(); cleanup(); vi.unstubAllGlobals() }
  })

  it('only arranges on click and keeps committed geometry when adding images or editing settings', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('first', 2, 20)]
      await nextTick()
      expect(state.placements).toEqual([])
      expect(state.layoutPending).toBe(true)
      state.resetLayout()
      const before = JSON.parse(JSON.stringify(state.placements))
      state.assets = [...state.assets, asset('new', 1, 10)]
      state.setAssetSize('first', 'widthMm', 3)
      state.setQuantity('first', 3)
      state.gapXmm = 4
      state.mode = 'neat'
      await nextTick()
      expect(state.placements).toEqual(before)
      expect(state.overviewBoards[0].placements).toEqual(before)
      expect(state.overviewBoards[0].assets[0].widthMm).toBe(20)
      expect(state.layoutPending).toBe(true)
      state.resetLayout()
      expect(state.layoutPending).toBe(false)
      expect(state.placementCounts.get('first')).toBe(3)
      expect(state.placementCounts.get('new')).toBe(1)
      expect(state.placements.find((p: any) => p.itemId === 'first').widthMm).toBe(30)
    } finally { cleanup() }
  })

  it('removes only deleted copies and preserves manual positions through lock and unlock', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('first', 1, 20), asset('second', 1, 20)]
      state.resetLayout()
      state.manualPlacements = [
        { itemId: 'first', xMm: 12, yMm: 17, widthMm: 20, heightMm: 20 },
        { itemId: 'second', xMm: 55, yMm: 36, widthMm: 20, heightMm: 20 },
      ]
      const before = JSON.parse(JSON.stringify(state.placements))
      state.lockSelected()
      expect(state.placements).toEqual(before)
      state.unlockGroup(state.groups[0].id)
      expect(state.placements).toEqual(before)
      state.removeAsset('first')
      await nextTick()
      expect(state.placements).toEqual([before[1]])
    } finally { cleanup() }
  })

  it('does not lock newly added pending images that have no placed copies yet', () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.mode = 'neat'
      state.assets = [asset('placed', 1, 20)]
      state.resetLayout()
      state.assets = [...state.assets, asset('pending', 1, 10)]
      state.lockSelected()
      expect(state.assets.find((item: any) => item.id === 'pending').lockedGroupId).toBeUndefined()
      expect(state.assets.find((item: any) => item.id === 'pending').selected).toBe(true)
      state.resetLayout()
      expect(state.placementCounts.get('pending')).toBe(1)
    } finally { cleanup() }
  })

  it('renders committed dimensions and angle without selection guides when exporting pending edits', () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [{ ...asset('one', 1, 20), ratioLocked: false }]
      state.resetLayout()
      state.setAssetSize('one', 'heightMm', 4)
      state.setRotation('one', 90)
      state.selectedPlacementIndices = [0]
      state.boxSelection = { pointerId: 1, startXmm: 0, startYmm: 0, xMm: 100, yMm: 100 }
      const context = { clearRect() {}, save() {}, restore() {}, rotate: vi.fn(), translate() {}, drawImage: vi.fn() }
      state.render(context, 108, 108, false)
      expect(context.rotate).toHaveBeenCalledExactlyOnceWith(0)
      expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(state.assets[0].image, -10, -10, 20, 20)
      expect(state.layoutPending).toBe(true)
    } finally { cleanup() }
  })

  it('直接操作：固定调整栏且不再显示调整、框选模式开关', async () => {
    const app = createSSRApp(Workspace)
    app.component('RouterLink', { render: () => null })
    const html = await renderToString(app)
    const toolbar = html.match(/<div\b[^>]*aria-label="画板工具栏"[\s\S]*?(?=<div[^>]*aria-label="画布区域")/)![0]
    expect(toolbar).not.toContain('>调整</button>')
    expect(toolbar).not.toContain('>框选图案</button>')
    expect(html).toContain('aria-label="选中图片调整"')
    expect(html).toContain('空白处拖框')
    expect(html).not.toContain('>单张调整</button>')
  })

  it.each(['mouse', 'touch'])('直接操作：空白处框选、Shift 追加和点选切换，取消保留原选择（%s）', async pointerType => {
    const { state, asset, cleanup } = mountWorkspace()
    const canvas = { getBoundingClientRect: () => ({ left: 40, top: 60, width: 216, height: 222 }),
      setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, getContext: () => null }
    const event = (x: number, y: number, type = 'pointermove', shiftKey = false) => ({
      clientX: 40 + x * 2, clientY: 60 + y * 2, pointerId: 1, pointerType, button: 0,
      isPrimary: true, type, shiftKey, preventDefault() {} })
    try {
      state.assets = [asset('one', 3, 10)]
      state.resetLayout()
      state.manualPlacements = [10, 35, 70].map(xMm => ({ itemId: 'one', xMm, yMm: 10, widthMm: 10, heightMm: 10 }))
      state.preview = canvas
      state.numberingEnabled = true
      const before = JSON.stringify(state.placements)
      state.onPointerDown(event(5, 5, 'pointerdown'))
      state.onPointerMove(event(41, 16))
      expect(state.selectedPlacementIndices).toEqual([0, 1])
      state.onPointerEnd(event(41, 16, 'pointerup'))
      state.onPointerDown(event(80, 24, 'pointerdown', true))
      state.onPointerMove(event(74, 14, 'pointermove', true))
      state.onPointerEnd(event(74, 14, 'pointerup', true))
      expect(state.selectedPlacementIndices).toEqual([0, 1, 2])
      state.onPointerDown(event(5, 5, 'pointerdown'))
      state.onPointerMove(event(16, 16))
      expect(state.selectedPlacementIndices).toEqual([0])
      state.onPointerEnd(event(16, 16, 'pointercancel'))
      expect(state.selectedPlacementIndices).toEqual([0, 1, 2])
      state.onPointerDown(event(15, 15, 'pointerdown', true))
      expect(state.selectedPlacementIndices).toEqual([1, 2])
      state.onPointerDown(event(40, 15, 'pointerdown', true))
      expect(state.selectedPlacementIndices).toEqual([2])
      expect(state.selectedPlacementIndex).toBe(2)
      state.onPointerDown(event(5, 5, 'pointerdown'))
      state.onPointerEnd(event(41, 16, 'pointerup'))
      expect(JSON.stringify(state.placements)).toBe(before)
      expect(state.layoutPending).toBe(false)
      state.onWorkspaceKeydown({ key: 'Escape', preventDefault() {} })
      expect(state.selectedPlacementIndices).toEqual([])
      state.exporting = true
      state.onPointerDown(event(15, 15, 'pointerdown'))
      expect(state.selectedPlacementIndex).toBeNull()
    } finally { state.preview = null; cleanup() }
  })

  it.each(['mouse', 'touch'])('画板四角缩放：实时预览、松手生效、取消保留原尺寸（%s）', pointerType => {
    const { state, asset, cleanup } = mountWorkspace()
    const canvas = { getBoundingClientRect: () => ({ left: 40, top: 60, width: 216, height: 222 }),
      setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(), getContext: () => null }
    const event = (x: number, y: number, type = 'pointermove') => ({
      clientX: 40 + x * 2, clientY: 60 + y * 2, pointerId: 1, pointerType, button: 0,
      currentTarget: canvas, isPrimary: true, type, preventDefault() {},
    })
    const original = { itemId: 'one', xMm: 10, yMm: 10, widthMm: 20, heightMm: 10 }
    const neighbor = { ...original, xMm: 50 }
    try {
      state.assets = [asset('one', 2, 20)]
      state.resetLayout()
      state.manualPlacements = [original, neighbor]
      state.numberingEnabled = true
      state.footerText = '001'
      state.preview = canvas
      state.onPointerDown(event(20, 15, 'pointerdown'))
      state.onPointerEnd(event(20, 15, 'pointerup'))
      expect(state.resizeOutline).toBeTruthy()

      state.startPlacementResize('se', event(30, 20, 'pointerdown'))
      state.onPointerMove(event(40, 25))
      expect(state.selectedSize).toEqual({ ...original, widthMm: 30, heightMm: 15 })
      expect(state.placements).toEqual([original, neighbor])

      state.onPointerMove(event(60, 35))
      expect(state.selectedSize.widthMm).toBe(30)
      expect(state.status).toContain('重叠')
      state.onPointerEnd(event(60, 35, 'pointerup'))
      expect(state.placements).toEqual([{ ...original, widthMm: 30, heightMm: 15 }, neighbor])

      state.startPlacementResize('nw', event(10, 10, 'pointerdown'))
      state.onPointerMove(event(20, 15))
      expect(state.selectedSize.widthMm).toBeCloseTo(20)
      state.onPointerEnd(event(20, 15, 'pointercancel'))
      expect(state.selectedSize.widthMm).toBe(30)
      expect(state.placements[1]).toEqual(neighbor)
      expect(canvas.releasePointerCapture).toHaveBeenCalledWith(1)
    } finally { state.preview = null; cleanup() }
  })

  it.each(['mouse', 'touch'])('直接操作：点选不误移，多选整体拖动且按整体边界限位（%s）', pointerType => {
    const { state, asset, cleanup } = mountWorkspace()
    const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 108, height: 108 }),
      setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, getContext: () => null }
    const event = (x: number, y: number, type = 'pointermove', shiftKey = false) => ({
      clientX: x, clientY: y, pointerId: 1, pointerType, button: 0, isPrimary: true, type, shiftKey, preventDefault() {} })
    try {
      state.assets = [asset('one', 3, 10)]
      state.resetLayout()
      state.manualPlacements = [10, 40, 80].map(xMm => ({ itemId: 'one', xMm, yMm: 10, widthMm: 10, heightMm: 10 }))
      state.preview = canvas
      const before = JSON.parse(JSON.stringify(state.placements))
      state.onPointerDown(event(15, 15, 'pointerdown'))
      expect(state.selectedPlacementIndex).toBe(0)
      state.onPointerMove(event(16, 16))
      state.onPointerEnd(event(16, 16, 'pointerup'))
      expect(state.placements).toEqual(before)
      state.onPointerDown(event(45, 15, 'pointerdown', true))
      expect(state.selectedPlacementIndices).toEqual([0, 1])
      state.onPointerDown(event(15, 15, 'pointerdown'))
      state.onPointerMove(event(20, 35))
      expect(state.placements.slice(0, 2).map((p: any) => [p.xMm, p.yMm])).toEqual([[15, 30], [45, 30]])
      state.onPointerMove(event(115, 35))
      expect(state.placements.slice(0, 2).map((p: any) => [p.xMm, p.yMm])).toEqual([[64, 30], [94, 30]])
      state.onPointerMove(event(-85, 35))
      state.onPointerEnd(event(-85, 35, 'pointerup'))
      expect(state.placements.slice(0, 2).map((p: any) => [p.xMm, p.yMm])).toEqual([[4, 30], [34, 30]])
      expect(state.placements.map((p: any) => [p.widthMm, p.heightMm])).toEqual([[10, 10], [10, 10], [10, 10]])
      expect(state.placements[2]).toEqual(before[2])
      expect(state.selectedPlacementIndices).toEqual([0, 1])
      state.onPointerDown(event(5, 80, 'pointerdown'))
      state.onPointerEnd(event(5, 80, 'pointerup'))
      expect(state.selectedPlacementIndices).toEqual([])
      expect(state.selectedPlacementIndex).toBeNull()
    } finally { state.preview = null; cleanup() }
  })

  it('直接操作：多选拖动整组拒绝重叠，取消移动恢复原位置，切换画板清空选区', () => {
    const { state, asset, cleanup } = mountWorkspace()
    const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 108, height: 108 }),
      setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, getContext: () => null }
    const event = (x: number, y: number, type = 'pointermove', shiftKey = false) => ({
      clientX: x, clientY: y, pointerId: 1, button: 0, isPrimary: true, type, shiftKey, preventDefault() {} })
    try {
      state.assets = [asset('one', 3, 10)]
      state.resetLayout()
      state.manualPlacements = [10, 35, 80].map(xMm => ({ itemId: 'one', xMm, yMm: 10, widthMm: 10, heightMm: 10 }))
      state.preview = canvas
      const before = JSON.parse(JSON.stringify(state.placements))
      state.onPointerDown(event(5, 5, 'pointerdown'))
      state.onPointerEnd(event(46, 21, 'pointerup'))
      state.onPointerDown(event(15, 15, 'pointerdown'))
      state.onPointerMove(event(50, 15))
      expect(state.placements.slice(0, 2).map((p: any) => p.xMm)).toEqual([45, 70])
      state.onPointerMove(event(51, 15))
      expect(state.placements.slice(0, 2).map((p: any) => p.xMm)).toEqual([45, 70])
      expect(state.status).toContain('重叠')
      state.onPointerEnd(event(51, 15, 'pointercancel'))
      expect(state.placements).toEqual(before)
      state.boards = [state.snapshotBoard(), state.snapshotBoard()]
      state.selectBoard(1)
      expect(state.selectedPlacementIndices).toEqual([])
      expect(state.selectedPlacementIndex).toBeNull()
    } finally { state.preview = null; cleanup() }
  })

  it.each(['mouse', 'touch'])('box-selects instances and spaces them without rearranging other images using %s', async pointerType => {
    const { state, asset, cleanup } = mountWorkspace()
    const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 108, height: 108 }),
      setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, getContext: () => null }
    const event = (x: number, y: number, type = 'pointermove') => ({ clientX: x, clientY: y, pointerId: 1,
      pointerType, button: 0, isPrimary: true, type, preventDefault() {} })
    try {
      state.assets = [asset('one', 4, 10)]
      state.resetLayout()
      state.manualPlacements = [
        { itemId: 'one', xMm: 10, yMm: 10, widthMm: 10, heightMm: 10 },
        { itemId: 'one', xMm: 35, yMm: 20, widthMm: 20, heightMm: 20 },
        { itemId: 'one', xMm: 80, yMm: 15, widthMm: 10, heightMm: 10 },
        { itemId: 'one', xMm: 10, yMm: 70, widthMm: 10, heightMm: 10 },
      ]
      state.preview = canvas
      state.onPointerDown(event(5, 5, 'pointerdown'))
      state.onPointerMove(event(95, 50))
      state.onPointerEnd(event(95, 50, 'pointerup'))
      expect(state.selectedPlacementIndices).toEqual([0, 1, 2])
      state.distributeSelected('x')
      expect(state.placements.map((p: any) => [p.xMm, p.yMm])).toEqual([[10, 20], [40, 15], [80, 20], [10, 70]])
      expect(state.layoutPending).toBe(false)
      state.onPointerDown(event(5, 5, 'pointerdown'))
      state.onPointerEnd(event(95, 100, 'pointercancel'))
      expect(state.boxSelection).toBeNull()
      state.clearCanvasSelection()
      await nextTick()
      expect(state.selectedPlacementIndices).toEqual([])
    } finally { state.preview = null; cleanup() }
  })

  it('swaps two selected photos immediately or via two-step single-selection pick mode', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 108, height: 108 }),
      setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, getContext: () => null }
    const ptr = (x: number, y: number, shiftKey = false) => ({ clientX: x, clientY: y, pointerId: 1,
      pointerType: 'mouse', button: 0, isPrimary: true, shiftKey, type: 'pointerdown', preventDefault() {} })
    try {
      state.assets = [asset('apple', 1, 15), asset('santa', 1, 15)]
      state.resetLayout()
      state.manualPlacements = [
        { itemId: 'apple', xMm: 10, yMm: 10, widthMm: 15, heightMm: 15 },
        { itemId: 'santa', xMm: 40, yMm: 10, widthMm: 15, heightMm: 15 },
      ]
      state.preview = canvas
      // Way 1: select both via Shift+click, then click swapSelected
      state.onPointerDown(ptr(17, 17, false))
      state.onPointerEnd(ptr(17, 17, false))
      state.onPointerDown(ptr(47, 17, true))
      expect(state.selectedPlacementIndices).toEqual([0, 1])
      state.swapSelected()
      expect(state.placements[0]!.xMm).toBeCloseTo(40, 5)
      expect(state.placements[1]!.xMm).toBeCloseTo(10, 5)

      // Way 2: select 1 photo, click swapSelected to enter pick mode, then click the 2nd photo
      state.clearCanvasSelection()
      state.onPointerDown(ptr(47, 17, false))
      state.onPointerEnd(ptr(47, 17, false))
      expect(state.selectedPlacementIndices).toEqual([0])
      state.swapSelected()
      expect(state.swapSourceIndex).toBe(0)
      state.onPointerDown(ptr(17, 17, false))
      expect(state.swapSourceIndex).toBeNull()
      expect(state.placements[0]!.xMm).toBeCloseTo(10, 5)
      expect(state.placements[1]!.xMm).toBeCloseTo(40, 5)
    } finally { state.preview = null; cleanup() }
  })

  it('deletes an earlier inactive board without changing the active layout or shared images', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    vi.stubGlobal('window', { confirm: () => true })
    try {
      state.assets = [asset('shared', 9)]
      state.resetLayout()
      state.createRemainingBoard()
      state.createRemainingBoard()
      state.manualPlacements = [{ itemId: 'shared', xMm: 7, yMm: 8, widthMm: 30, heightMm: 30 }]
      state.dpi = 300
      await nextTick()
      // DPI changes don't rearrange the active manual layout.
      state.overviewOpen = true
      const before = JSON.stringify(state.placements)
      state.removeBoard(1)
      await nextTick()
      expect(state.boards).toHaveLength(2)
      expect(state.activeBoardIndex).toBe(1)
      expect(JSON.stringify(state.placements)).toBe(before)
      expect(state.overviewOpen).toBe(true)
      expect(state.overviewBoards.map((board: any) => [board.index, board.placements.length])).toEqual([[0, 4], [1, 1]])
      expect(revoke).not.toHaveBeenCalledWith('blob:shared')
      state.selectBoard(0)
      state.selectBoard(1)
      await nextTick()
      expect(JSON.stringify(state.placements)).toBe(before)
      expect(state.dpi).toBe(300)
      expect(state.assets[0].quantity).toBe(1)
    } finally { cleanup(); revoke.mockRestore(); vi.unstubAllGlobals() }
  })

  it('deletes the active board, restores its neighbor and releases only unshared images', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    vi.stubGlobal('window', { confirm: () => true })
    try {
      state.assets = [asset('shared', 9)]
      state.resetLayout()
      state.createRemainingBoard()
      state.lockSelected()
      const neighbor = JSON.stringify(state.placements)
      state.createRemainingBoard()
      state.assets = [...state.assets, asset('only-deleted', 1, 10)]
      await nextTick()
      state.overviewOpen = true
      state.removeBoard(2)
      await nextTick()
      expect(state.activeBoardIndex).toBe(1)
      expect(state.boards).toHaveLength(2)
      expect(state.overviewBoards).toHaveLength(2)
      expect(JSON.stringify(state.placements)).toBe(neighbor)
      expect(state.groups).toHaveLength(1)
      expect(state.overviewOpen).toBe(true)
      expect(revoke).toHaveBeenCalledWith('blob:only-deleted')
      expect(revoke).not.toHaveBeenCalledWith('blob:shared')
      state.removeBoard(1)
      await nextTick()
      expect(state.activeBoardIndex).toBe(0)
      expect(state.overviewBoards).toHaveLength(1)
      expect(state.assets[0].quantity).toBe(4)
      expect(state.placements).toHaveLength(4)
    } finally { cleanup(); revoke.mockRestore(); vi.unstubAllGlobals() }
  })

  it('keeps the initial board and leaves all boards unchanged on cancellation or while busy', () => {
    const { state, asset, cleanup } = mountWorkspace()
    vi.stubGlobal('window', { confirm: () => false })
    try {
      state.assets = [asset('one', 5)]
      state.resetLayout()
      state.createRemainingBoard()
      const before = JSON.stringify(state.overviewBoards)
      state.removeBoard(1)
      vi.stubGlobal('window', { confirm: () => true })
      for (const index of [0, -1, 1.5, 99]) state.removeBoard(index)
      state.exporting = true
      state.removeBoard(1)
      state.exporting = false
      state.uploading = true
      state.removeBoard(1)
      state.uploading = false
      expect(state.activeBoardIndex).toBe(1)
      expect(JSON.stringify(state.overviewBoards)).toBe(before)
    } finally { cleanup(); vi.unstubAllGlobals() }
  })

  it('renders close controls only for added board tabs', async () => {
    const app = createSSRApp({
      ...Workspace,
      setup(props: any, context: any) {
        const state = (Workspace as any).setup(props, context)
        state.boards.value = [null, state.snapshotBoard(), state.snapshotBoard()]
        return state
      },
    })
    app.component('RouterLink', { render: () => null })
    const html = await renderToString(app)
    expect(html).toContain('aria-label="删除画板 2"')
    expect(html).toContain('aria-label="删除画板 3"')
    expect(html).not.toContain('aria-label="删除画板 1"')
  })

  it('edits independent gaps and row breaks only in custom mode, preserving board settings', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('one', 5)]
      const input = { valueAsNumber: 11.6, value: '11.6' }
      state.setAssetGap('one', 'x', { target: input })
      expect(input.value).toBe('12')
      expect(state.assets[0].gapXmm).toBe(12)
      state.setAssetGap('one', 'y', { target: { valueAsNumber: 0, value: '0' } })
      state.setAssetNewRow('one', true)
      state.resetLayout()
      await nextTick()
      expect(state.assets[0].startNewRow).toBe(true)
      expect(state.placements).toHaveLength(2)
      state.createRemainingBoard()
      await nextTick()
      expect(state.assets[0]).toMatchObject({ gapXmm: 12, gapYmm: 0, startNewRow: true, quantity: 3 })
      state.mode = 'smart'
      state.resetLayout()
      await nextTick()
      expect(state.placements).toHaveLength(3)
      state.setAssetGap('one', 'x', { target: { valueAsNumber: 12, value: '12' } })
      expect(state.assets[0].gapXmm).toBe(12)
      state.mode = 'custom'
      state.setAssetGap('one', 'x', { target: { valueAsNumber: NaN, value: '' } })
      state.resetLayout()
      await nextTick()
      expect(state.assets[0].gapXmm).toBeUndefined()
      expect(state.placements).toHaveLength(3)
      state.selectBoard(0)
      await nextTick()
      expect(state.assets[0]).toMatchObject({ gapXmm: 12, gapYmm: 0, startNewRow: true })
      state.lockSelected()
      state.setAssetGap('one', 'x', { target: { valueAsNumber: 9, value: '9' } })
      state.setAssetNewRow('one', false)
      expect(state.assets[0]).toMatchObject({ gapXmm: 12, startNewRow: true })
    } finally { cleanup() }
  })

  it.each([['custom', 'free'], ['smart', 'free'], ['smart', 'rows'], ['smart', 'columns'], ['neat', 'free']])(
    'uses list order and updates priority when moving images in %s/%s', async (mode, grouping) => {
      const { state, asset, cleanup } = mountWorkspace()
      try {
        state.mode = mode
        state.grouping = grouping
        state.assets = [{ ...asset('first', 4), important: false }, { ...asset('second', 1, 100), important: true }]
        state.resetLayout()
        await nextTick()
        expect(state.placements.map((p: any) => p.itemId)).toEqual(Array(4).fill('first'))
        state.reorderAsset('second', 0)
        await nextTick()
        expect(state.assets.map((a: any) => a.id)).toEqual(['second', 'first'])
        expect(state.placements.map((p: any) => p.itemId)).toEqual(Array(4).fill('first'))
        state.resetLayout()
        expect(state.placements.map((p: any) => p.itemId)).toEqual(['second'])
        state.reorderAsset('second', -1)
        state.reorderAsset('missing', 1)
        expect(state.assets.map((a: any) => a.id)).toEqual(['second', 'first'])
        state.reorderAsset('second', 1)
        state.resetLayout()
        await nextTick()
        expect(state.placements.map((p: any) => p.itemId)).toEqual(Array(4).fill('first'))
        expect(state.mode).toBe(mode)
      } finally { cleanup() }
    },
  )

  it('deletes a locked image and removes its placements without deleting its group neighbors', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('first', 1), asset('second', 1)]
      state.resetLayout()
      await nextTick()
      state.lockSelected()
      state.removeAsset('first')
      await nextTick()
      expect(state.assets.map((a: any) => a.id)).toEqual(['second'])
      expect(state.placements.map((p: any) => p.itemId)).toEqual(['second'])
      expect(state.groups).toHaveLength(1)
    } finally { cleanup() }
  })

  it.each(['mouse', 'touch'])('reorders on pointer release from the handle using %s without rearranging during drag', async (pointerType) => {
    const { state, asset, cleanup } = mountWorkspace()
    const handle = { setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, focus() {} }
    const event = (clientY: number, pointerId = 1) => ({ pointerId, pointerType, button: 0, isPrimary: true,
      clientX: 350, clientY, currentTarget: handle, preventDefault() {} })
    try {
      state.assets = [asset('A', 4), asset('B', 1, 100), asset('C', 1, 100)]
      state.resetLayout()
      for (const [index, id] of ['A', 'B', 'C'].entries()) {
        state.setAssetRow(id, { getBoundingClientRect: () => ({ top: index * 100, bottom: (index + 1) * 100, left: 0, right: 400, height: 100 }) })
      }
      state.startAssetDrag('C', event(250))
      state.moveAssetDrag(event(10))
      expect(state.assets.map((a: any) => a.id)).toEqual(['A', 'B', 'C'])
      expect(state.placements.map((p: any) => p.itemId)).toEqual(Array(4).fill('A'))
      expect(state.assetDropIndicator).toEqual({ id: 'A', side: 'before' })
      state.finishAssetDrag(event(10, 2))
      expect(state.assets.map((a: any) => a.id)).toEqual(['A', 'B', 'C'])
      state.finishAssetDrag(event(10))
      await nextTick()
      expect(state.assets.map((a: any) => a.id)).toEqual(['C', 'A', 'B'])
      expect(state.placements.map((p: any) => p.itemId)).toEqual(Array(4).fill('A'))
      state.resetLayout()
      expect(state.placements.map((p: any) => p.itemId)).toEqual(['C'])
      expect(state.assetDrag).toBeNull()
      state.reorderAsset('C', 2)
      expect(state.assets.map((a: any) => a.id)).toEqual(['A', 'B', 'C'])
      state.startAssetDrag('A', event(50))
      state.moveAssetDrag(event(290))
      expect(state.assetDropIndicator).toEqual({ id: 'C', side: 'after' })
      state.finishAssetDrag(event(290))
      expect(state.assets.map((a: any) => a.id)).toEqual(['B', 'C', 'A'])
    } finally { cleanup() }
  })

  it('cancels handle sorting on a tap, pointer cancellation, outside drop or board change', () => {
    const { state, asset, cleanup } = mountWorkspace()
    const handle = { setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, focus() {} }
    const event = (clientY: number, clientX = 350) => ({ pointerId: 1, pointerType: 'touch', button: 0, isPrimary: true,
      clientX, clientY, currentTarget: handle, preventDefault() {} })
    try {
      state.assets = [asset('A', 1), asset('B', 1)]
      state.setAssetRow('A', { getBoundingClientRect: () => ({ top: 0, bottom: 100, left: 0, right: 400, height: 100 }) })
      state.setAssetRow('B', { getBoundingClientRect: () => ({ top: 100, bottom: 200, left: 0, right: 400, height: 100 }) })
      state.startAssetDrag('A', event(50))
      state.finishAssetDrag(event(52))
      expect(state.assets.map((a: any) => a.id)).toEqual(['A', 'B'])
      state.startAssetDrag('A', event(50))
      state.moveAssetDrag(event(190))
      state.cancelAssetDrag()
      state.finishAssetDrag(event(190))
      expect(state.assets.map((a: any) => a.id)).toEqual(['A', 'B'])
      state.startAssetDrag('A', event(50))
      state.finishAssetDrag(event(190, 600))
      expect(state.assets.map((a: any) => a.id)).toEqual(['A', 'B'])
      state.startAssetDrag('A', event(50))
      state.assets = [asset('different-board', 1)]
      expect(state.assetDrag).toBeNull()
      state.finishAssetDrag(event(190))
      expect(state.assets.map((a: any) => a.id)).toEqual(['different-board'])
      state.exporting = true
      state.startAssetDrag('different-board', event(50))
      expect(state.assetDrag).toBeNull()
    } finally { cleanup() }
  })

  it('supports keyboard ordering from the handle without moving locked placements', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('A', 1), { ...asset('B', 1), selected: false }, { ...asset('C', 1), selected: false }]
      state.resetLayout()
      state.lockSelected()
      const locked = JSON.stringify(state.placements)
      const handle = { isConnected: true, focus: vi.fn() }
      state.onAssetOrderKey('C', { key: 'Home', currentTarget: handle, preventDefault() {} })
      await nextTick()
      expect(state.assets.map((a: any) => a.id)).toEqual(['C', 'A', 'B'])
      expect(handle.focus).toHaveBeenCalledWith({ preventScroll: true })
      expect(JSON.stringify(state.placements)).toBe(locked)
      state.onAssetOrderKey('C', { key: 'ArrowDown', preventDefault() {} })
      expect(state.assets.map((a: any) => a.id)).toEqual(['A', 'C', 'B'])
      state.onAssetOrderKey('C', { key: 'End', preventDefault() {} })
      expect(state.assets.map((a: any) => a.id)).toEqual(['A', 'B', 'C'])
      state.uploading = true
      state.onAssetOrderKey('C', { key: 'Home', preventDefault() {} })
      expect(state.assets.map((a: any) => a.id)).toEqual(['A', 'B', 'C'])
    } finally { cleanup() }
  })

  it('renders compact right-side drag and delete controls without numbers or arrow buttons', async () => {
    const app = createSSRApp({
      ...Workspace,
      setup(props: any, context: any) {
        const state = (Workspace as any).setup(props, context)
        state.assets.value = [{ id: 'one', name: '示例', url: 'blob:one', width: 100, height: 100,
          widthMm: 20, heightMm: 20, quantity: 1, selected: true, rotationDeg: 0, ratioLocked: true }]
        return state
      },
    })
    app.component('RouterLink', { render: () => null })
    const html = await renderToString(app)
    expect(html).toContain('aria-label="拖拽排序 示例"')
    expect(html).not.toContain('aria-label="上移 示例"')
    expect(html).not.toContain('aria-label="下移 示例"')
    expect(html).not.toContain('排版优先级 1')
    expect(html).toMatch(/class="studio-asset-actions"[\s\S]*aria-label="拖拽排序 示例"[\s\S]*aria-label="删除 示例"/)
    expect(html).toMatch(/<button[^>]*aria-label="删除 示例"[^>]*><svg/)
    expect(html).not.toContain('aria-label="示例 优先排版"')
    expect(html).toContain('aria-label="示例 横向间距毫米"')
    expect(html).toContain('aria-label="示例 纵向间距毫米"')
    expect(html).toContain('aria-label="示例 另起一行"')
    expect(html).toMatch(/class="studio-asset-thumb"[^>]*>\s*<input[^>]*aria-label="示例 宽度厘米"/)
  })

  it('exports all populated boards with their own size, DPI and dated filenames without switching the editor', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const downloads: string[] = []
    const encoded: { width: number; height: number; dpi: number }[] = []
    const canvases: { width: number; height: number }[] = []
    const png = vi.spyOn(studioImage, 'canvasPng').mockImplementation(async (canvas, dpi) => {
      encoded.push({ width: canvas.width, height: canvas.height, dpi })
      return new Blob(['png'], { type: 'image/png' })
    })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    vi.stubGlobal('document', {
      body: { append() {} },
      createElement(tag: string) {
        if (tag === 'a') return { href: '', download: '', click() { downloads.push(this.download) }, remove() {} }
        const canvas = { width: 0, height: 0, getContext: () => ({ clearRect() {}, save() {}, restore() {}, rotate() {}, translate() {}, drawImage() {} }) }
        canvases.push(canvas)
        return canvas
      },
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-15T17:20:00Z'))
    try {
      state.assets = [{ ...asset('one', 5), ratioLocked: false }]
      state.resetLayout()
      state.dpi = 254
      await nextTick()
      state.createRemainingBoard()
      await nextTick()
      state.customWidth = 60
      state.customHeight = 100
      state.orientation = 'portrait'
      state.dpi = 127
      state.manualPlacements = [{ itemId: 'one', xMm: 7, yMm: 8, widthMm: 30, heightMm: 30 }]
      await nextTick()
      const before = JSON.stringify(state.manualPlacements)
      state.generated = { url: 'blob:previous', name: 'previous.png', size: 3 }
      state.overviewOpen = true
      await state.exportAllBoards()
      expect(downloads).toEqual(['20261016_自定义_108x108mm_画板1.png', '20261016_自定义_60x100mm_画板2.png'])
      expect(encoded).toEqual([{ width: 1080, height: 1080, dpi: 254 }, { width: 300, height: 500, dpi: 127 }])
      expect(canvases.every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true)
      expect(state.activeBoardIndex).toBe(1)
      expect(JSON.stringify(state.manualPlacements)).toBe(before)
      expect(state.generated.url).toBe('blob:previous')
      expect(state.overviewOpen).toBe(true)
      expect(state.exporting).toBe(false)
      png.mockRejectedValueOnce(new Error('PNG 编码失败'))
      await state.exportAllBoards()
      expect(state.status).toContain('导出中断：PNG 编码失败')
      expect(state.exporting).toBe(false)
      expect(state.batchExportLabel).toBe('')
      expect(canvases.every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true)
      state.assets = []
      state.manualPlacements = []
      await nextTick()
      await state.exportAllBoards()
      expect(downloads).toHaveLength(3)
      expect(downloads[2]).toBe('20261016_自定义_108x108mm_画板1.png')
      state.assets = [{ ...asset('one', 1), ratioLocked: false }]
      await nextTick()
      state.manualPlacements = [{ itemId: 'one', xMm: 7, yMm: 8, widthMm: 30, heightMm: 30 }]
      await nextTick()
      await state.generate()
      expect(state.generated.name).toBe('20261016_自定义_60x100mm_画板2.png')
    } finally { png.mockRestore(); cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() }
  })

  it('validates saved boards before exporting and skips empty boards', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('one', 5)]
      state.resetLayout()
      state.dpi = 0
      await nextTick()
      state.createRemainingBoard()
      await nextTick()
      state.dpi = 300
      await state.exportAllBoards()
      expect(state.status).toContain('画板 1')
      expect(state.status).toContain('DPI')
      expect(state.exporting).toBe(false)
      state.boards = state.boards.map((board: any) => board ? { ...board, dpi: 300,
        manualPlacements: [{ itemId: 'one', xMm: 0, yMm: 4, widthMm: 50, heightMm: 50 }] } : board)
      await state.exportAllBoards()
      expect(state.status).toContain('画板 1')
      expect(state.status).toContain('4mm 留边')
      state.boards = [null]
      state.activeBoardIndex = 0
      state.assets = []
      state.groups = []
      state.manualPlacements = []
      await state.exportAllBoards()
      expect(state.status).toContain('没有可导出的图案')
    } finally { cleanup() }
  })

  it('explicitly restores the detail view display after leaving overview', async () => {
    for (const overview of [false, true, false]) {
      const app = createSSRApp({
        ...Workspace,
        setup(props: any, context: any) {
          const state = (Workspace as any).setup(props, context)
          state.overviewOpen.value = overview
          return state
        },
      })
      app.component('RouterLink', { render: () => null })
      const html = await renderToString(app)
      const detail = html.match(/<div\b[^>]*data-studio-view="editor"[^>]*>/)?.[0]
      expect(detail).toBeDefined()
      expect(detail).toContain(`display:${overview ? 'none' : 'flex'}`)
      expect(html).toContain('aria-label="排版实时预览"')
    }
  })

  function mountWorkspace() {
    const app = renderer.createApp({ ...Workspace, render: () => null })
    app.provide(ssrContextKey, {})
    const vm = app.mount({})
    const state = (vm.$ as unknown as { setupState: Record<string, any> }).setupState
    state.numberingEnabled = false
    // Fresh boards default to 共1张·第1张; most fixtures opt out to keep footers minimal.
    state.sheetTotal = ''
    state.sheetIndex = ''
    state.useContours = false
    state.preset = 'custom'
    state.customWidth = 108
    state.customHeight = 108
    state.gapXmm = 0
    state.gapYmm = 0
    // Four 46mm copies fit in this 108mm fixture with zero gaps.
    const asset = (id: string, quantity: number, widthMm = 46) => ({
      id, name: id, url: `blob:${id}`, image: {}, width: 100, height: 100,
      widthMm, heightMm: widthMm, quantity, selected: true,
      important: true, ratioLocked: true, rotationDeg: 0,
    })
    return { state, asset, cleanup: () => { state.assets = []; state.boards = []; app.unmount() } }
  }

  it('shows saved locked boards and the latest active layout without changing editor state', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('one', 5)]
      state.resetLayout()
      await nextTick()
      state.lockSelected()
      state.createRemainingBoard()
      await nextTick()
      state.customWidth = 60
      state.customHeight = 100
      state.orientation = 'portrait'
      state.manualPlacements = [{ itemId: 'one', xMm: 7, yMm: 8, widthMm: 30, heightMm: 30 }]
      await nextTick()
      state.generated = { url: 'blob:export', name: 'export.png', size: 10 }
      state.overviewOpen = true
      const summary = state.overviewBoards
      expect(summary).toHaveLength(2)
      expect(summary[0].placements).toHaveLength(4)
      expect(summary[1].paper).toEqual({ widthMm: 60, heightMm: 100, marginMm: 4 })
      expect(summary[1].placements).toEqual([{ itemId: 'one', xMm: 7, yMm: 8, widthMm: 30, heightMm: 30 }])
      await nextTick()
      expect(state.activeBoardIndex).toBe(1)
      expect(state.generated?.url).toBe('blob:export')
      state.editOverviewBoard(0)
      await nextTick()
      expect(state.overviewOpen).toBe(false)
      expect(state.activeBoardIndex).toBe(0)
      expect(state.groups).toHaveLength(1)
      expect(state.placements).toHaveLength(4)
      state.overviewOpen = true
      state.editOverviewBoard(0)
      expect(state.overviewOpen).toBe(false)
    } finally { cleanup() }
  })

  it('draws each thumbnail using its own paper, image and placement geometry', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      // This case checks artwork transforms; watermark rendering has its own cases above.
      state.watermarkEnabled = false
      state.assets = [{ ...asset('one', 5), ratioLocked: false }]
      state.resetLayout()
      await nextTick()
      state.createRemainingBoard()
      await nextTick()
      state.customWidth = 60
      state.customHeight = 100
      state.orientation = 'portrait'
      state.manualPlacements = [{ itemId: 'one', xMm: 7, yMm: 8, widthMm: 30, heightMm: 30 }]
      state.overviewOpen = true
      const context = { clearRect() {}, save() {}, restore() {}, rotate() {}, translate: vi.fn(), drawImage: vi.fn() }
      const canvas = { width: 0, height: 0, getContext: () => context }
      state.setOverviewCanvas(0, canvas)
      expect([canvas.width, canvas.height]).toEqual([400, 400])
      expect(context.drawImage).toHaveBeenCalledTimes(4)
      context.drawImage.mockClear()
      state.setOverviewCanvas(1, canvas)
      expect([canvas.width, canvas.height]).toEqual([240, 400])
      expect(context.translate).toHaveBeenLastCalledWith(88, 92)
      expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(state.assets[0].image, -60, -60, 120, 120)
    } finally { cleanup() }
  })

  it('normalizes gap input to whole millimeters before rearranging', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.assets = [asset('one', 2, 40)]
      const input = { valueAsNumber: 2.6, value: '2.6' }
      state.onGapChange('x', { target: input })
      expect(state.placements).toEqual([])
      state.resetLayout()
      await nextTick()
      expect(state.gapXmm).toBe(3)
      expect(input.value).toBe('3')
      expect(state.placements[1].xMm - state.placements[0].xMm).toBe(43)
      for (const [axis, value, expected] of [['y', -4, 0], ['x', 40.8, 30], ['y', 4.2, 4]] as const) {
        state.onGapChange(axis, { target: { valueAsNumber: value, value: String(value) } })
        expect(axis === 'x' ? state.gapXmm : state.gapYmm).toBe(expected)
      }
      state.onGapChange('y', { target: { valueAsNumber: NaN, value: '' } })
      expect(state.gapYmm).toBe(4)
      expect(state.mode).toBe('custom')
    } finally { cleanup() }
  })

  it('renders the selected-image controls outside the canvas container', async () => {
    const app = createSSRApp({
      ...Workspace,
      setup(props: any, context: any) {
        const state = (Workspace as any).setup(props, context)
        state.useContours.value = false
        state.assets.value = [{ id: 'one', name: '图片', url: 'blob:one', width: 100, height: 100,
          widthMm: 50, heightMm: 50, quantity: 1, selected: true, rotationDeg: 0, ratioLocked: true }]
        state.resetLayout()
        state.selectedPlacementIndex.value = 0
        return state
      },
    })
    app.component('RouterLink', { render: () => null })
    const html = await renderToString(app)
    const between = html.match(/<\/canvas>([\s\S]*?)<section\b[^>]*aria-label="选中图片调整"/)
    expect(between).not.toBeNull()
    expect(between![1]).toContain('aria-label="画布缩放"')
    const area = html.match(/<div\b[^>]*aria-label="画布区域"[\s\S]*?(?=<section\b[^>]*aria-label="选中图片调整")/)![0]
    const openContainers = [...area.matchAll(/<\/?div\b[^>]*>/g)].reduce((count, [tag]) => count + (tag.startsWith('</') ? -1 : 1), 0)
    expect(openContainers).toBe(0)
  })

  it('renders every artboard preview and its edit entry in overview mode', async () => {
    const app = createSSRApp({
      ...Workspace,
      setup(props: any, context: any) {
        const state = (Workspace as any).setup(props, context)
        state.useContours.value = false
        state.preset.value = 'custom'
        state.customWidth.value = 108
        state.customHeight.value = 108
        state.gapXmm.value = 0
        state.gapYmm.value = 0
        state.assets.value = [{ id: 'one', name: '图片', url: 'blob:one', width: 100, height: 100,
          widthMm: 50, heightMm: 50, quantity: 5, selected: true, rotationDeg: 0, ratioLocked: true }]
        state.resetLayout()
        state.createRemainingBoard()
        state.overviewOpen.value = true
        return state
      },
    })
    app.component('RouterLink', { render: () => null })
    const html = await renderToString(app)
    for (const index of [1, 2]) {
      expect(html).toContain(`aria-label="画板 ${index} 排版预览"`)
      expect(html).toContain(`aria-label="编辑画板 ${index}"`)
    }
    expect(html).toContain('一键导出全部 PNG')
  })

  it('defaults to 600 DPI and imports original sizes without tying them to export DPI', async () => {
    const { state, cleanup } = mountWorkspace()
    class DecodedImage {
      naturalWidth = 1500
      naturalHeight = 750
      onload?: () => void
      set src(_value: string) { queueMicrotask(() => this.onload?.()) }
      async decode() {}
    }
    vi.stubGlobal('Image', DecodedImage)
    try {
      expect(state.mode).toBe('custom')
      expect(state.dpi).toBe(600)
      await state.addFiles([new File(['no metadata'], 'plain.png', { type: 'image/png' })])
      expect(state.assets[0].widthMm).toBe(63.5)
      expect(state.assets[0].heightMm).toBe(31.75)
      state.dpi = 300
      await nextTick()
      expect(state.assets[0].widthMm).toBe(63.5)
      expect(state.assets[0].heightMm).toBe(31.75)
      // A PNG pHYs chunk with 11811 pixels/meter represents 300 DPI.
      const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 9, 112, 72, 89, 115, 0, 0, 46, 35, 0, 0, 46, 35, 1, 0, 0, 0, 0])
      await state.addFiles([new File([png], 'source.png', { type: 'image/png' })])
      expect(state.assets[1].widthMm).toBeCloseTo(127, 2)
      expect(state.assets[1].heightMm).toBeCloseTo(63.5, 2)
      state.dpi = NaN
      await state.addFiles([new File(['no metadata'], 'fallback.png', { type: 'image/png' })])
      expect(state.assets[2].widthMm).toBe(127)
      expect(state.assets[2].heightMm).toBe(63.5)
    } finally {
      state.assets.forEach((item: any) => URL.revokeObjectURL(item.url))
      cleanup()
      vi.unstubAllGlobals()
    }
  })

  it.each(['custom', 'smart', 'neat'])('moves only remaining quantities to new boards in %s mode', async (mode) => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.mode = mode
      state.grouping = 'rows'
      state.assets = [asset('one', 9)]
      state.resetLayout()
      await nextTick()
      expect(state.placements).toHaveLength(4)
      state.createRemainingBoard()
      await nextTick()
      expect(state.activeBoardIndex).toBe(1)
      expect(state.assets[0].quantity).toBe(5)
      expect(state.placements).toHaveLength(4)
      expect(state.mode).toBe(mode)
      expect(state.grouping).toBe('rows')
      expect(state.assets[0].id).toBe('one')
      state.createRemainingBoard()
      await nextTick()
      expect(state.assets[0].quantity).toBe(1)
      expect(state.placements).toHaveLength(1)
      state.createRemainingBoard()
      expect(state.boards).toHaveLength(3)
      state.selectBoard(0)
      await nextTick()
      expect(state.assets[0].quantity).toBe(4)
      expect(state.placements).toHaveLength(4)
      state.createRemainingBoard()
      expect(state.boards).toHaveLength(3)
    } finally { cleanup() }
  })

  it('applies 隔行错开 on layout and remembers the setting per board', async () => {
    const app = createSSRApp(Workspace)
    app.component('RouterLink', { render: () => null })
    const html = await renderToString(app)
    expect(html).toContain('隔行错开')
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.gapXmm = 0
      state.gapYmm = 0
      state.assets = [asset('one', 6, 50)]
      state.resetLayout()
      expect(state.staggerRows).toBe(false)
      const before = state.placements.map((p: any) => p.xMm)
      state.staggerRows = true
      expect(state.layoutPending).toBe(true)
      expect(state.placements.map((p: any) => p.xMm)).toEqual(before)
      state.resetLayout()
      expect(state.placements.map((p: any) => p.xMm)).toEqual([4, 54, 29])
      state.createRemainingBoard()
      expect(state.staggerRows).toBe(true)
      state.staggerRows = false
      state.selectBoard(0)
      expect(state.staggerRows).toBe(true)
    } finally { cleanup() }
  })

  it('carries inherited 隔行错开 spacing when the preceding image stays on the old board', () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.staggerRows = true
      state.assets = [{ ...asset('a', 1, 40), gapXmm: 8, gapYmm: 1 }, asset('b', 8, 30)]
      state.resetLayout()
      state.createRemainingBoard()
      expect(state.assets.map((item: any) => item.id)).toEqual(['b'])
      const [first, second] = state.placements
      expect(second.xMm - first.xMm - first.widthMm).toBe(8)
      const nextRow = state.placements.find((slot: any) => slot.yMm > first.yMm)
      expect(nextRow.yMm - first.yMm - first.heightMm).toBe(1)
    } finally { cleanup() }
  })

  it('preserves manual positions and independent settings when switching boards', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.mode = 'smart'
      state.dpi = 500
      state.assets = [asset('one', 5)]
      await nextTick()
      state.manualPlacements = [{ itemId: 'one', xMm: 7, yMm: 8, widthMm: 40, heightMm: 40 }]
      state.createRemainingBoard()
      await nextTick()
      expect(state.assets[0].quantity).toBe(4)
      state.setAssetSize('one', 'widthMm', 3)
      state.dpi = 300
      await nextTick()
      state.selectBoard(0)
      await nextTick()
      expect(state.placements).toEqual([{ itemId: 'one', xMm: 7, yMm: 8, widthMm: 40, heightMm: 40 }])
      expect(state.assets[0].widthMm).toBe(46)
      expect(state.dpi).toBe(500)
      state.selectBoard(1)
      await nextTick()
      expect(state.assets[0].widthMm).toBe(30)
      expect(state.dpi).toBe(300)
    } finally { cleanup() }
  })

  it('does not create an empty board for oversized images or non-count modes', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.mode = 'smart'
      state.assets = [asset('large', 3, 110)]
      await nextTick()
      state.createRemainingBoard()
      expect(state.boards).toHaveLength(1)
      expect(state.assets[0].quantity).toBe(3)
      expect(state.status).toContain('尺寸')
      state.mode = 'balanced'
      state.assets = [asset('one', 5)]
      await nextTick()
      state.createRemainingBoard()
      expect(state.boards).toHaveLength(1)
    } finally { cleanup() }
  })

  it.each(['custom', 'neat'])('counts locked copies once and transfers only their unlocked remainder in %s', async mode => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.mode = mode
      state.assets = [asset('one', 5)]
      state.resetLayout()
      await nextTick()
      state.lockSelected()
      await nextTick()
      state.createRemainingBoard()
      await nextTick()
      expect(state.assets[0].quantity).toBe(1)
      expect(state.assets[0].lockedGroupId).toBeUndefined()
      expect(state.groups).toHaveLength(0)
      state.selectBoard(0)
      await nextTick()
      expect(state.groups).toHaveLength(1)
      expect(state.placements).toHaveLength(4)
    } finally { cleanup() }
  })

  it('omits fulfilled and unchecked images while preserving per-image remainder', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    try {
      state.mode = 'custom'
      state.assets = [asset('first', 3), asset('second', 6), { ...asset('unchecked', 10), selected: false }]
      state.resetLayout()
      await nextTick()
      expect(state.placementCounts.get('first')).toBe(3)
      expect(state.placementCounts.get('second')).toBe(1)
      expect(state.overflow).toBe(5)
      state.createRemainingBoard()
      await nextTick()
      expect(state.assets.map((item: any) => [item.id, item.quantity])).toEqual([['second', 5]])
      expect(state.overflow).toBe(1)
      state.selectBoard(0)
      await nextTick()
      expect(state.assets.map((item: any) => [item.id, item.quantity])).toEqual([['first', 3], ['second', 1], ['unchecked', 10]])
      expect(state.overflow).toBe(0)
    } finally { cleanup() }
  })

  it('keeps shared image resources usable when removed from another board', async () => {
    const { state, asset, cleanup } = mountWorkspace()
    const url = URL.createObjectURL(new Blob(['image-data']))
    try {
      state.mode = 'custom'
      state.assets = [{ ...asset('one', 5), url }]
      state.resetLayout()
      await nextTick()
      state.createRemainingBoard()
      await nextTick()
      state.removeAsset('one')
      expect(await (await fetch(url)).text()).toBe('image-data')
      state.selectBoard(0)
      await nextTick()
      expect(state.placements).toHaveLength(4)
      state.removeAsset('one')
      await expect(fetch(url)).rejects.toThrow()
    } finally { URL.revokeObjectURL(url); cleanup() }
  })
})

describe('workspace editing preserves the selected layout mode', () => {
  it.each(['balanced', 'compact', 'custom', 'smart', 'neat'])('keeps %s when editing image details and bulk settings', async (mode) => {
    const app = renderer.createApp({ ...Workspace, render: () => null })
    app.provide(ssrContextKey, {})
    const vm = app.mount({})
    // script setup bindings are internal and omitted from Vue's public instance type.
    const state = (vm.$ as unknown as { setupState: Record<string, any> }).setupState
    try {
      state.mode = mode
      state.useContours = false
      state.assets = [{ id: 'one', width: 1000, height: 500, widthMm: 50, heightMm: 25,
        quantity: 1, selected: true, important: false, ratioLocked: true, rotationDeg: 0 }]
      state.setAssetSize('one', 'widthMm', 6)
      expect(state.mode).toBe(mode)
      expect(state.assets[0].widthMm).toBe(60)
      state.setQuantity('one', 3)
      expect(state.mode).toBe(mode)
      expect(state.assets[0].quantity).toBe(3)
      state.bulkLongEdgeCm = 4
      state.bulkQuantity = 2
      state.applyBulk()
      expect(state.mode).toBe(mode)
      expect(state.assets[0].widthMm).toBe(40)
      expect(state.assets[0].quantity).toBe(2)
      await nextTick()
      expect(state.placements).toEqual([])
      state.resetLayout()
      expect(state.placements.length).toBeGreaterThan(0)
      if (mode === 'custom' || mode === 'smart' || mode === 'neat') expect(state.placements).toHaveLength(2)
    } finally {
      state.assets = []
      app.unmount()
    }
  })

  it('auto-arranges A5 portrait into top1-bottom2 when selecting split mode and switching templates', async () => {
    const app = renderer.createApp({ ...Workspace, render: () => null })
    app.provide(ssrContextKey, {})
    const vm = app.mount({})
    const state = (vm.$ as unknown as { setupState: Record<string, any> }).setupState
    try {
      state.useContours = false
      state.setPaperPreset('A5')
      state.assets = [{
        id: 'p1', name: 'p1.png', url: '', image: { naturalWidth: 686, naturalHeight: 1000 },
        width: 686, height: 1000, widthMm: 34.3, heightMm: 50,
        quantity: 1, selected: true, ratioLocked: true, rotationDeg: 0,
      }]
      // Selecting split mode triggers automatic layout immediately without clicking 排版
      state.selectMode('split')
      await nextTick()
      expect(state.orientation).toBe('portrait')
      expect(state.layoutPending).toBe(false)
      expect(state.placements).toHaveLength(3)
      expect(state.placements[0].rotationDeg).toBe(90)
      expect(state.placements[1].rotationDeg).toBeUndefined()
      expect(state.paperMarginError).toBe('')
      expect(state.patternSpacingError).toBe('')

      // Switching split template immediately updates layout
      state.selectSplitTemplate('grid-2x2')
      await nextTick()
      expect(state.placements).toHaveLength(4)
      expect(state.layoutPending).toBe(false)

      // Toggling auto-rotate immediately updates layout
      state.selectSplitTemplate('top1-bottom2')
      state.setSplitAutoRotate(false)
      await nextTick()
      expect(state.placements[0].rotationDeg).toBeUndefined()
    } finally {
      state.assets = []
      app.unmount()
    }
  })
})
