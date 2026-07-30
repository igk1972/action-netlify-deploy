import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  buildUploadList,
  collectFiles,
  type FileEntry,
  parseManifestCache,
  runConcurrent,
  type StatusInfo,
  shouldInclude
} from '../src/netlify-deploy'

describe('shouldInclude', () => {
  test('includes regular files', () => {
    expect(shouldInclude('index.html')).toBe(true)
    expect(shouldInclude('css/style.css')).toBe(true)
    expect(shouldInclude('js/app.js')).toBe(true)
    expect(shouldInclude('deep/nested/file.txt')).toBe(true)
  })

  test('excludes node_modules', () => {
    expect(shouldInclude('node_modules/foo/bar.js')).toBe(false)
    expect(shouldInclude('src/node_modules/foo.js')).toBe(false)
  })

  test('excludes hidden files', () => {
    expect(shouldInclude('.gitignore')).toBe(false)
    expect(shouldInclude('.env')).toBe(false)
    expect(shouldInclude('dir/.hidden')).toBe(false)
  })

  test('includes .well-known', () => {
    expect(shouldInclude('.well-known/acme-challenge/token')).toBe(true)
  })

  test('excludes __MACOSX', () => {
    expect(shouldInclude('__MACOSX/foo')).toBe(false)
    expect(shouldInclude('dir/__MACOSX/bar')).toBe(false)
  })
})

describe('runConcurrent', () => {
  test('processes all items', async () => {
    const results: number[] = []
    await runConcurrent([1, 2, 3, 4, 5], 2, async item => {
      results.push(item)
    })
    expect(results.sort()).toEqual([1, 2, 3, 4, 5])
  })

  test('handles empty array', async () => {
    const results: number[] = []
    await runConcurrent([], 5, async item => {
      results.push(item)
    })
    expect(results).toEqual([])
  })

  test('respects concurrency limit', async () => {
    let maxActive = 0
    let active = 0
    await runConcurrent([1, 2, 3, 4, 5, 6], 2, async () => {
      active++
      if (active > maxActive) maxActive = active
      await new Promise(r => setTimeout(r, 10))
      active--
    })
    expect(maxActive).toBeLessThanOrEqual(2)
  })

  test('rejects on first error', async () => {
    await expect(
      runConcurrent([1, 2, 3], 2, async item => {
        if (item === 2) throw new Error('fail')
      })
    ).rejects.toThrow('fail')
  })

  test('works with concurrency of 1', async () => {
    const order: number[] = []
    await runConcurrent([1, 2, 3], 1, async item => {
      order.push(item)
    })
    expect(order).toEqual([1, 2, 3])
  })
})

describe('buildUploadList', () => {
  const entry = (hash: string): FileEntry => ({
    normalizedPath: `path-${hash}`,
    filepath: `/tmp/${hash}`,
    hash,
    assetType: 'file'
  })

  test('collects required files present in the map', () => {
    const fileMap = new Map<string, FileEntry[]>([
      ['a', [entry('a')]],
      ['b', [entry('b')]]
    ])
    const {uploadList, missing} = buildUploadList(
      ['a', 'b'],
      fileMap,
      [],
      new Map()
    )
    expect(uploadList.map(e => e.hash)).toEqual(['a', 'b'])
    expect(missing).toEqual([])
  })

  test('reports required SHAs absent from the maps as missing', () => {
    const fileMap = new Map<string, FileEntry[]>([['a', [entry('a')]]])
    const {uploadList, missing} = buildUploadList(
      ['a', 'ghost'],
      fileMap,
      [],
      new Map()
    )
    expect(uploadList.map(e => e.hash)).toEqual(['a'])
    expect(missing).toEqual(['ghost'])
  })

  test('reports missing functions too', () => {
    const fnMap = new Map<string, FileEntry>([['fn1', entry('fn1')]])
    const {uploadList, missing} = buildUploadList(
      [],
      new Map(),
      ['fn1', 'fnX'],
      fnMap
    )
    expect(uploadList.map(e => e.hash)).toEqual(['fn1'])
    expect(missing).toEqual(['fnX'])
  })
})

describe('parseManifestCache', () => {
  const cache = (overrides: Record<string, unknown> = {}): string =>
    JSON.stringify({
      version: 1,
      siteId: 'site-1',
      deployId: 'deploy-1',
      files: {'/index.html': 'abc'},
      ...overrides
    })

  test('returns the files when site and deploy match', () => {
    expect(parseManifestCache(cache(), 'site-1', 'deploy-1')).toEqual({
      '/index.html': 'abc'
    })
  })

  test('rejects a manifest from another deploy', () => {
    expect(parseManifestCache(cache(), 'site-1', 'deploy-2')).toBeUndefined()
  })

  test('rejects a manifest from another site', () => {
    expect(parseManifestCache(cache(), 'site-2', 'deploy-1')).toBeUndefined()
  })

  test('rejects an unknown cache version', () => {
    expect(
      parseManifestCache(cache({version: 2}), 'site-1', 'deploy-1')
    ).toBeUndefined()
  })

  test('rejects malformed JSON', () => {
    expect(
      parseManifestCache('{not json', 'site-1', 'deploy-1')
    ).toBeUndefined()
  })

  test('rejects files that are not a string map', () => {
    expect(
      parseManifestCache(cache({files: ['/index.html']}), 'site-1', 'deploy-1')
    ).toBeUndefined()
    expect(
      parseManifestCache(
        cache({files: {'/index.html': 42}}),
        'site-1',
        'deploy-1'
      )
    ).toBeUndefined()
  })

  test('accepts an empty manifest', () => {
    expect(
      parseManifestCache(cache({files: {}}), 'site-1', 'deploy-1')
    ).toEqual({})
  })
})

describe('collectFiles', () => {
  test('skips symlinks and warns instead of dropping them silently', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collect-'))
    try {
      fs.writeFileSync(path.join(dir, 'real.txt'), 'x')
      fs.symlinkSync(path.join(dir, 'real.txt'), path.join(dir, 'link.txt'))

      const warnings: StatusInfo[] = []
      const files = await collectFiles(
        dir,
        () => true,
        s => warnings.push(s)
      )

      expect(files.map(f => f.relativePath)).toEqual(['real.txt'])
      expect(
        warnings.some(w => w.type === 'warning' && w.msg.includes('link.txt'))
      ).toBe(true)
    } finally {
      fs.rmSync(dir, {recursive: true, force: true})
    }
  })
})
