import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { collectImageFiles, parseOrderFilePath, uploadSingleFile } from './sync_order_files.mjs'

test('parseOrderFilePath parses real desktop folder filenames cleanly', () => {
  const a = parseOrderFilePath('C:/Users/user/Desktop/自动生图存图/2026-12-23/261222-467958505110508_第二版_最终打印图.png')
  assert.deepEqual(
    {
      orderNumber: a.orderNumber,
      kind: a.kind,
      versionNo: a.versionNo,
      versionLabel: a.versionLabel,
      batchDate: a.batchDate,
      mime: a.mime,
    },
    {
      orderNumber: '261222-467958505110508',
      kind: 'final',
      versionNo: 2,
      versionLabel: '第二版',
      batchDate: '2026-12-23',
      mime: 'image/png',
    },
  )

  const b = parseOrderFilePath('C:/Users/user/Desktop/自动生图存图/2026-12-23/3317236644006252165_效果图.jpg')
  assert.equal(b.orderNumber, '3317236644006252165')
  assert.equal(b.kind, 'preview')
  assert.equal(b.versionNo, 1)
  assert.equal(b.mime, 'image/jpeg')

  assert.equal(parseOrderFilePath('C:/Users/user/Desktop/自动生图存图/notes.txt'), null)
})

test('collectImageFiles respects date filter and uploadSingleFile handles presign->qiniu->complete', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'order-sync-test-'))
  try {
    fs.mkdirSync(path.join(tmp, '2026-12-22'))
    fs.mkdirSync(path.join(tmp, '2026-12-23'))
    const fileOld = path.join(tmp, '2026-12-22', '111_效果图.jpg')
    const fileNew = path.join(tmp, '2026-12-23', '261222-467958505110508_正常排版图.png')
    fs.writeFileSync(fileOld, Buffer.from([1, 2, 3]))
    fs.writeFileSync(fileNew, Buffer.from([137, 80, 78, 71]))

    const filtered = collectImageFiles(tmp, '2026-12-23')
    assert.equal(filtered.length, 1)
    assert.equal(filtered[0].orderNumber, '261222-467958505110508')

    const calls = []
    const fakeFetch = async (url, init) => {
      calls.push({ url, method: init?.method })
      if (url.endsWith('/presign')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            data: { exists: false, uploadUrl: 'https://up-z2.qiniup.com', token: 'tok', objectKey: 'order-files/k.png' },
          }),
          { status: 200 },
        )
      }
      if (url === 'https://up-z2.qiniup.com') {
        return new Response(JSON.stringify({ key: 'order-files/k.png' }), { status: 200 })
      }
      if (url.endsWith('/complete')) {
        return new Response(
          JSON.stringify({ code: 0, message: 'success', data: { item: { id: 'a'.repeat(32) }, deduplicated: false } }),
          { status: 200 },
        )
      }
      throw new Error('Unexpected URL: ' + url)
    }

    const res = await uploadSingleFile(filtered[0], { apiUrl: 'https://pic.example.com', fetchImpl: fakeFetch })
    assert.equal(res.status, 'uploaded')
    assert.equal(calls.length, 3)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
