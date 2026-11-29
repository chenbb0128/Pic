import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const roots = ['web', 'vagaga'] as const

function setup(root: typeof roots[number]) {
  const directory = new URL(`../../../${root}/public/embedded/heart-star/`, import.meta.url)
  const html = readFileSync(new URL('index.html', directory), 'utf8')
  const start = html.indexOf('const customAssets=')
  const initialize = html.slice(start, html.indexOf('\nObject.entries(templates)', start))
  const scope: Record<string, any> = {}
  for (const match of html.matchAll(/<script src="\.\/([^"?]+\.js)(?:\?[^"\s]*)?"/g)) {
    const code = readFileSync(new URL(match[1]!, directory), 'utf8')
    if ([...initialize.matchAll(/\b(HeartStar\w+)\./g)].some(api => code.includes(`globalThis.${api[1]} =`))) {
      new Function('globalThis', code)(scope)
    }
  }
  const assets = new Function(...Object.keys(scope), `${initialize};return customAssets`)(...Object.values(scope))
  return { directory, html, assets }
}

describe.each(roots)('%s I ♥ ME correction', root => {
  it('renders every legacy VE asset with matching ME artwork and metadata', () => {
    const { directory, assets } = setup(root)
    const aliases = Object.entries(assets).filter(([id]) => id.startsWith('ive-'))
    expect(aliases.length).toBeGreaterThanOrEqual(30)
    for (const [id, asset] of aliases as [string, any][]) {
      const original = assets[id.replace(/^ive-/, 'ime-')]
      expect(asset).toMatchObject({ name: original.name, baseName: original.baseName,
        group: 'I ♥ ME 组合', frame: original.frame, nativeW: original.nativeW, nativeH: original.nativeH })
      expect(readFileSync(new URL(asset.src, directory)).equals(readFileSync(new URL(original.src, directory)))).toBe(true)
      expect(readFileSync(new URL(`assets/${id}.png`, directory)).equals(readFileSync(new URL(original.src, directory)))).toBe(true)
    }
  })

  it('offers only canonical ME entries in the picker while keeping legacy IDs resolvable', () => {
    const { html, assets } = setup(root)
    const start = html.indexOf('function customAssetEntries()')
    const entries = new Function('customAssets', `${html.slice(start, html.indexOf('\n', start))};return customAssetEntries()`)(assets)
    expect(entries.length).toBeGreaterThan(30)
    expect(entries.some(([id]: [string]) => id.startsWith('ive-'))).toBe(false)
    expect(entries.some(([id]: [string]) => id === 'ime-rose')).toBe(true)
    expect(assets['ive-rose']).toBeDefined()
    expect(html).not.toContain('I ♥ VE')
    const optionsStart = html.indexOf('function customAssetOptions(')
    const options = html.slice(optionsStart, html.indexOf('\n}', optionsStart) + 2)
    const select = { value: '', append() {} }
    new Function('customAssets', 'customAssetEntries', 'document', 'select',
      `${options};customAssetOptions(select,'ive-rose')`)(assets, () => entries,
      { createElement: () => ({ append() {} }) }, select)
    expect(select.value).toBe('ime-rose')
  })

  it('uses ME IDs in the A02 and A09 presets', () => {
    const { directory, assets } = setup(root)
    const scope: any = {}
    new Function('globalThis', readFileSync(new URL('heart-preset.js', directory), 'utf8'))(scope)
    const arrange = (rows: any[]) => {
      const placements = rows.flatMap(row => row.groups.map((g: any) => ({ assetId: g.assetId, x: 0, y: 0, w: 1, h: 1 })))
      return { placements, slots: placements.map(() => ({ row: 0, column: 0 })) }
    }
    for (const build of [scope.HeartStarPreset.build, scope.HeartStarPreset.buildPortrait]) {
      const cfg = build(assets, arrange)
      expect(cfg.placements.every((p: any) => !p.assetId.startsWith('ive-'))).toBe(true)
    }
  })
})
