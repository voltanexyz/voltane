import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from '@scure/bip39'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { english, generateMnemonic, mnemonicToAccount } from 'viem/accounts'
import { subject } from '../src/auth.ts'
import { loopAddress, scan, transfersIn } from '../src/chain.ts'
import { missing, type Env } from '../src/config.ts'
import { MODELS } from '../src/models.ts'
import { loadServerKey, openRequest, openResponse, sealRequest, sealResponse } from '../src/seal.ts'
import { complete, parseAsk, usageOfStream } from '../src/upstream.ts'
import { code } from './helpers.ts'
const eq: typeof assert.equal = assert.equal

async function serverKey() { const p = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair; return loadServerKey(JSON.stringify(await crypto.subtle.exportKey('jwk', p.privateKey))) }
test('encryption: round trip, rejected if tampered or sealed with another key', async () => {
  const sk = await serverKey(), { envelope, key } = await sealRequest(sk.publicKey, sk.kid, { secret: 'hello' })
  assert.ok(!JSON.stringify(envelope).includes('hello')); const o = await openRequest(sk, envelope); eq(o.body.secret, 'hello')
  const s = await sealResponse(o.key, sk.kid, { reply: 1 }); eq((await openResponse(key, sk.kid, s)).reply, 1)
  await assert.rejects(openRequest(sk, { ...envelope, ct: 'AAAA' + envelope.ct.slice(4) })); await assert.rejects(openRequest(await serverKey(), envelope))
  await assert.rejects(openRequest(sk, { ...envelope, iv: s.iv, ct: s.ct })) // a reply cannot be replayed as a request
})
test('Privy login: valid tokens accepted, forged/expired/wrong-app tokens rejected', async () => {
  const good = await generateKeyPair('ES256'), evil = await generateKeyPair('ES256'), ks = createLocalJWKSet({ keys: [{ ...(await exportJWK(good.publicKey)), alg: 'ES256' }] })
  const e = { ENV: 'testnet', PRIVY_APP_ID: 'app' } as Env
  const mk = (k: any, o: any = {}) => new SignJWT({}).setProtectedHeader({ alg: 'ES256' }).setIssuer(o.iss ?? 'privy.io').setAudience(o.aud ?? 'app').setSubject('did:privy:1').setExpirationTime(o.exp ?? '1h').sign(k)
  const as = (t: string) => subject(e, new Request('http://x', { headers: { authorization: `Bearer ${t}` } }), ks)
  eq(await as(await mk(good.privateKey)), 'did:privy:1')
  for (const t of [await mk(evil.privateKey), await mk(good.privateKey, { aud: 'other' }), await mk(good.privateKey, { iss: 'x' }), await mk(good.privateKey, { exp: 1 }), 'a.b.c', await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setIssuer('local-dev').setSubject('x').setExpirationTime('1h').sign(new TextEncoder().encode('x'.repeat(32)))]) await assert.rejects(as(t), code('unauthenticated'))
})
test('mainnet refuses to run until every setting is filled in', () => {
  const e: any = { ENV: 'mainnet' }; assert.ok(!missing(e).includes('CLOSE_AT') && missing({ ...e, CLOSE_AT: 'soon' }).includes('CLOSE_AT') && missing(e).includes('TREASURY') && missing(e).length >= 8)
  assert.ok(missing({ ENV: 'mainnet', ALLOWED_ORIGINS: '*' } as any).includes('ALLOWED_ORIGINS'))
})
test('Loop addresses from the public key match the operator private key', () => {
  const w = generateMnemonic(english), x = HDKey.fromMasterSeed(mnemonicToSeedSync(w)).derive("m/44'/60'/7'").publicExtendedKey
  for (const i of [1, 2, 77]) eq(loopAddress(x, i), mnemonicToAccount(w, { path: `m/44'/60'/7'/0/${i}` }).address.toLowerCase())
})
test('blockchain: only real, successful, confirmed USDG transfers count', async () => {
  const T = '0x' + '11'.repeat(20), TO = '0x' + '22'.repeat(20), FROM = '0x' + '33'.repeat(20), tx = '0x' + 'ab'.repeat(32), p = (a: string) => '0x' + a.slice(2).padStart(64, '0')
  const log = (address: string) => ({ address, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', p(FROM), p(TO)], data: '0x' + (5_000_000).toString(16).padStart(64, '0'), transactionHash: tx, logIndex: '0x1' })
  const st: any = { chain: '0x7a0', head: 100, status: '0x1' }
  const srv = createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { const { method, params } = JSON.parse(b); const res: any = { eth_chainId: st.chain, eth_blockNumber: '0x' + st.head.toString(16), eth_getTransactionReceipt: { status: st.status, blockNumber: '0x5a', logs: [log('0x' + '99'.repeat(20)), log(T)] }, eth_getLogs: [log(T)] }; if (method === 'eth_getLogs') st.q = params[0]; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ result: res[method] })) }) })
  await new Promise<void>((r) => srv.listen(0, r)); const url = `http://127.0.0.1:${(srv.address() as any).port}`
  try {
    const e: any = { RPC_URL: url, TOKEN_ADDRESS: T, TREASURY: TO, CHAIN_ID: '1952', CONFIRMATIONS: '5' }
    await assert.rejects(transfersIn({ ...e, CHAIN_ID: '196' }, tx), code('wrong_chain'))
    assert.deepEqual(await transfersIn(e, tx), [{ tx, log: 1, from: FROM, to: TO, amount: 5_000_000 }]) // fake token ignored
    st.head = 92; await assert.rejects(transfersIn(e, tx), code('tx_pending')); st.head = 100; st.status = '0x0'; await assert.rejects(transfersIn(e, tx), code('tx_failed')); await assert.rejects(transfersIn(e, '0x1'), code('invalid'))
    assert.deepEqual(await scan(e, undefined, [TO]), { next: 96, found: [] }); const r = await scan(e, 90, [TO]); eq(r.next, 96); eq(r.found.length, 1); eq(st.q.toBlock, '0x5f')
  } finally { srv.close() }
})
test('AI: unknown fields dropped, token limit enforced, images rejected', () => {
  const a = parseAsk({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 1e9, model: 'mahal', user: 'x', temperature: 1 }, 1_024, 1_000)
  eq(a.max_tokens, 1_024); assert.deepEqual(Object.keys(a.extra), ['temperature']); assert.ok(a.est >= 1_024)
  assert.throws(() => parseAsk({ messages: [{ role: 'user', content: 'x'.repeat(2_000) }] }, 10, 1_000), code('too_long')); assert.throws(() => parseAsk({ messages: [{ role: 'user', content: [{ type: 'image_url' }] }] }, 10, 1_000), code('invalid')); assert.throws(() => parseAsk({}, 10, 10), code('invalid'))
})
test('AI: falls back when the primary provider fails, and stream tokens are counted', async () => {
  const seen: any[] = [], srv = createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { seen.push([q.url, q.headers.authorization, JSON.parse(b)]); if (q.url!.startsWith('/a')) { r.statusCode = 402; return r.end('provider secret') } r.write('data: {"choices":[{"delta":{"content":"ha'); setTimeout(() => r.end('lo"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":5}}\n\ndata: [DONE]\n\n'), 20) }) })
  await new Promise<void>((r) => srv.listen(0, r)); const u = `http://127.0.0.1:${(srv.address() as any).port}`, a = parseAsk({ messages: [{ role: 'user', content: 'hi' }] }, 10, 1_000)
  try {
    const e: any = { ENV: 'mainnet', UPSTREAM_BASE_URL: u + '/a', UPSTREAM_API_KEY: 'k1', FALLBACK_BASE_URL: u + '/b', FALLBACK_API_KEY: 'k2', FALLBACK_MODELS: JSON.stringify({ [MODELS[0].id]: 'cadangan' }) }
    const r = await complete(e, MODELS[0], a, true); eq(await usageOfStream(r.res.body as any, a), 12); eq(seen[1][1], 'Bearer k2'); eq(seen[1][2].model, 'cadangan'); eq(seen[0][2].model, MODELS[0].upstream)
    await assert.rejects(complete({ ...e, FALLBACK_API_KEY: '' }, MODELS[0], a, false), (x: any) => x.code === 'ai_unavailable' && !x.message.includes('provider secret')); await assert.rejects(complete({ ENV: 'mainnet' } as any, MODELS[0], a, false), code('ai_unavailable'))
  } finally { srv.close() }
})
test('blockchain: a refused wide scan continues in small pieces on the backup RPC, without gaps', async () => {
  const T = '0x' + '11'.repeat(20), TO = '0x' + '22'.repeat(20), p = (a: string) => '0x' + a.slice(2).padStart(64, '0'), at = [150, 1_250, 2_600], ranges: number[][] = []
  let failFrom = Infinity
  const serve = async (backup: boolean) => { const s = createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => {
    const { method, params } = JSON.parse(b); let out: any = { result: method === 'eth_chainId' ? '0xc4' : '0x' + (3_005).toString(16) }
    if (method === 'eth_getLogs') { const f = Number(params[0].fromBlock), t = Number(params[0].toBlock)
      if (!backup) out = { error: { code: 429, message: 'Too Many Requests' } }
      else if (t - f > 100 || f >= failFrom) out = { error: { code: 35, message: 'refused' } }
      else { ranges.push([f, t]); out = { result: at.filter((n) => n >= f && n <= t).map((n) => ({ address: T, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', p(T), p(TO)], data: p('0x05'), transactionHash: '0x' + n.toString(16).padStart(64, '0'), logIndex: '0x0' })) } } }
    r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(out)) }) }); await new Promise<void>((r) => s.listen(0, r)); return s }
  const a = await serve(false), b = await serve(true), url = (s: any) => `http://127.0.0.1:${s.address().port}`
  try {
    const e: any = { RPC_URL: url(a), RPC_BACKUP: url(b), TOKEN_ADDRESS: T, TREASURY: TO, CHAIN_ID: '196', CONFIRMATIONS: '5' }
    const one = await scan(e, 100, [TO]); eq(one.next, 2_100); eq(one.found.length, 2)
    const two = await scan(e, one.next, [TO]); eq(two.next, 3_001); eq(two.found.length, 1)
    ranges.forEach(([f], i) => eq(f, i ? ranges[i - 1][1] + 1 : 100))
    failFrom = 400; const cut = await scan(e, 100, [TO]); eq(cut.next, 400); eq(cut.found.length, 1); await assert.rejects(scan(e, 400, [TO]), code('chain_error'))
  } finally { a.close(); b.close() }
})
