import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MODELS } from '../src/models.ts'
import { complete, parseAsk } from '../src/upstream.ts'
const ask = parseAsk({ messages: [{ role: 'user', content: 'hai' }] }, 100, 10_000)
const run = async (codes: number[]) => {
  const real = globalThis.fetch; let n = 0
  globalThis.fetch = (async () => new Response('{}', { status: codes[n++] ?? 500 })) as typeof fetch
  try { return { r: await complete({ ENV: 'mainnet', UPSTREAM_API_KEY: 'x' } as any, MODELS[0], ask, false).then((r) => r.live, (e) => e.code), n } } finally { globalThis.fetch = real }
}
test('AI: only busy statuses are retried, and only once', async () => {
  assert.deepEqual(await run([429, 200]), { r: true, n: 2 })
  assert.deepEqual(await run([503, 503, 200]), { r: 'ai_unavailable', n: 2 })
  assert.deepEqual(await run([402, 200]), { r: 'ai_unavailable', n: 1 })
  assert.deepEqual(await run([400, 200]), { r: 'ai_rejected', n: 1 })
})
