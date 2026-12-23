import { describe, expect, it, vi, afterEach } from 'vitest'
import { parseOrderFileName, sha256HexSync, uploadOrderFile } from './orderFiles'

describe('orderFiles service', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('parses real Xiaoman order filenames across platforms, kinds, and revisions', () => {
    expect(parseOrderFileName('261222-467958505110508_效果图.jpg')).toEqual({
      orderNumber: '261222-467958505110508',
      kind: 'preview',
      versionNo: 1,
      versionLabel: '第一版',
      batchDate: '',
    })

    expect(parseOrderFileName('261222-467958505110508_第二版_最终打印图.png', '', '2026-12-23')).toEqual({
      orderNumber: '261222-467958505110508',
      kind: 'final',
      versionNo: 2,
      versionLabel: '第二版',
      batchDate: '2026-12-23',
    })

    expect(parseOrderFileName('3317236644006252165_第三版_正常排版图.png')).toEqual({
      orderNumber: '3317236644006252165',
      kind: 'normal',
      versionNo: 3,
      versionLabel: '第三版',
      batchDate: '',
    })

    expect(parseOrderFileName('P813416599661016151_最终打印图.png')).toEqual({
      orderNumber: 'P813416599661016151',
      kind: 'final',
      versionNo: 1,
      versionLabel: '第一版',
      batchDate: '',
    })

    expect(parseOrderFileName('custom.png', 'ORDER-999', '2026-12-23')).toEqual({
      orderNumber: 'ORDER-999',
      kind: 'other',
      versionNo: 1,
      versionLabel: '第一版',
      batchDate: '2026-12-23',
    })
  })

  it('computes standard SHA-256 digests in pure JS fallback', () => {
    const digest = sha256HexSync(new TextEncoder().encode('abc'))
    expect(digest).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('skips Qiniu upload when presign reports existing record and tolerates Qiniu 614 on retry', async () => {
    const file = new File([new Uint8Array([137, 80, 78, 71])], '261222-467958505110508_最终打印图.png', { type: 'image/png' })
    const savedItem = {
      id: 'a'.repeat(32),
      orderNumber: '261222-467958505110508',
      batchDate: '2026-12-23',
      kind: 'final',
      versionNo: 1,
      versionLabel: '第一版',
      fileName: file.name,
      mime: 'image/png',
      byteLength: 4,
      sha256: 'b'.repeat(64),
      createdAt: '2026-12-23T08:00:00Z',
      previewUrl: 'https://cdn.example.com/preview',
      downloadUrl: 'https://cdn.example.com/download?attname=x',
    }

    // Case 1: deduplicated at presign
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 0, message: 'success', data: { exists: true, item: savedItem } }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const dedup = await uploadOrderFile(file, { batchDate: '2026-12-23' })
    expect(dedup.deduplicated).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Case 2: Qiniu returns 614 (already uploaded in earlier interrupted attempt) -> still calls complete
    fetchMock.mockReset()
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            data: { exists: false, uploadUrl: 'https://up-z2.qiniup.com', token: 'tok', objectKey: 'order-files/x.png' },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce({ ok: false, status: 614, text: async () => 'file exists' } as Response)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, message: 'success', data: { item: savedItem, deduplicated: false } }), { status: 200 }),
      )

    const res = await uploadOrderFile(file, { batchDate: '2026-12-23' })
    expect(res.deduplicated).toBe(false)
    expect(res.item.id).toBe(savedItem.id)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // Case 3: MinIO server upload mode (presign -> /upload)
    fetchMock.mockReset()
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            data: { exists: false, uploadMode: 'server', uploadUrl: '/api/v1/order-files/upload', objectKey: 'order-files/x.png' },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, message: 'success', data: { item: savedItem, deduplicated: false } }), { status: 200 }),
      )

    const minioRes = await uploadOrderFile(file, { batchDate: '2026-12-23' })
    expect(minioRes.deduplicated).toBe(false)
    expect(minioRes.item.id).toBe(savedItem.id)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
