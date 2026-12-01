// The cache reads the Worker's `caches.default` off globalThis, so the module
// typechecks without the Workers types (the market sites' build imports the
// tool list). In a Worker it must still use that cache; elsewhere every read
// is a miss.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recall, remember } from '../src/lib/cache.ts'

test('without a Workers cache every read is a miss and a write is a no-op', async () => {
  assert.equal(globalThis.caches, undefined)
  await remember('k', { a: 1 }, 60)
  assert.equal(await recall('k'), null)
})

test('with a Workers cache, a value is stored under our zone and read back', async () => {
  const entries = new Map()
  globalThis.caches = {
    default: {
      put: async (key, response) => { entries.set(key, await response.text()) },
      match: async key => entries.has(key) ? new Response(entries.get(key)) : undefined,
    },
  }
  try {
    await remember('search/x', { page: 2 }, 60)
    assert.deepEqual([...entries.keys()], ['https://mcp.easygroupflights.com/__cache/search/x'])
    assert.deepEqual(await recall('search/x'), { page: 2 })
    assert.equal(await recall('search/y'), null)
  }
  finally {
    delete globalThis.caches
  }
})
