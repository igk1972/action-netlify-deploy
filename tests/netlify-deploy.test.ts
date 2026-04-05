import {runConcurrent, shouldInclude} from '../src/netlify-deploy'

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
