import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rpc } from '../src/chain.ts'
/** `bad` decides each host's answer; every call is recorded. */
const run = async (method: string, bad: (host: string, n: number) => 'putus' | 'tolak' | undefined, chains: Record<string, string> = {}, tag = '') => {
  const real = globalThis.fetch, log: string[] = []
  globalThis.fetch = (async (u: string, o: any) => {
    const host = new URL(u).hostname.split('-')[0], m = JSON.parse(o.body).method
    if (m === 'eth_chainId') return Response.json({ result: chains[host] ?? '0x1' })
    log.push(host); const b = bad(host, log.length)
    if (b === 'putus') throw new TypeError('putus')
    return Response.json(b ? { error: { code: -32005, message: 'limit' } } : { result: host })
  }) as typeof fetch
  try { return { r: await rpc({ RPC_URL: `http://a-${tag}`, RPC_BACKUP: `http://b-${tag}`, CHAIN_ID: '1' } as any, method, []).catch((e) => e.code), log: log.join('') } } finally { globalThis.fetch = real }
}
test('RPC: falls back when rejected or disconnected, sends are never retried', async () => {
  assert.deepEqual(await run('eth_call', () => undefined, {}, '1'), { r: 'a', log: 'a' })
  assert.deepEqual(await run('eth_call', (h) => h === 'a' ? 'tolak' : undefined, {}, '2'), { r: 'b', log: 'ab' })
  assert.deepEqual(await run('eth_getLogs', (_, n) => n < 3 ? 'putus' : undefined, {}, '3'), { r: 'a', log: 'aba' })
  assert.deepEqual(await run('eth_call', () => 'tolak', {}, '4'), { r: 'chain_error', log: 'abab' })
  assert.deepEqual(await run('eth_sendRawTransaction', () => 'putus', {}, '5'), { r: 'chain_unavailable', log: 'a' })
})
test('RPC: answers from the wrong network are never trusted', async () => {
  assert.deepEqual(await run('eth_call', (h) => h === 'a' ? 'tolak' : undefined, { b: '0x2' }, '6'), { r: 'chain_error', log: 'aa' })
  assert.deepEqual(await run('eth_call', () => undefined, { a: '0x2' }, '7'), { r: 'wrong_chain', log: '' })
})
