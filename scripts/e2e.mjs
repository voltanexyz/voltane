// End-to-end tests against a running local server (npm run dev).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts'
import { transferData } from '../ui/bridge.ts'
import { openResponse, sealRequest } from '../src/seal.ts'
const B = process.argv[2] ?? 'http://127.0.0.1:8787', ADMIN = /ADMIN_TOKEN='([^']+)'/.exec(readFileSync('.dev.vars', 'utf8'))[1]
const eq = assert.equal, DS = 'deepseek-v4.1-flash', GLM = 'glm-5.3-flash', run = Date.now().toString(36)
const api = async (t, m, p, b, h = {}) => { const r = await fetch(B + p, { method: m, headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), 'content-type': 'application/json', ...h }, body: b && JSON.stringify(b) }); return { s: r.status, h: r.headers, j: await r.json() } }
const must = async (...a) => { const r = await api(...a); assert.ok(r.s < 300, `${a[1]} ${a[2]} -> ${r.s} ${JSON.stringify(r.j)}`); return r.j }
let n = 0; const ok = (m) => console.log(`ok ${++n} ${m}`)

const cfg = await must(null, 'GET', '/api/config'); assert.ok(cfg.ready && cfg.notice.privacy); assert.ok(!JSON.stringify(cfg).includes('"d"')); ok('public config')
for (const p of ['chat', 'market', 'lend', 'positions', 'loop', 'balance', 'info', 'admin', 'login', 'prices', 'uses', 'how', 'faq']) { const r = await fetch(`${B}/${p}`, { redirect: 'manual' }); eq(r.status, 200, p); assert.ok((await r.text()).includes('id="main"') && r.headers.get('content-security-policy'), p) } ok('clean page addresses, security headers included')
eq((await api(null, 'GET', '/api/me')).s, 401); eq((await api('fake', 'GET', '/api/me')).s, 401); eq((await api('fake', 'GET', '/api/admin/overview')).s, 403); eq((await api(null, 'GET', '/x')).s, 401); ok('unauthorized requests rejected')
for (const p of [`/api/markets/${GLM}`, '/api/rentals/offers', '/api/loans/offers']) eq((await api(null, 'GET', p)).s, 200, p)
eq((await api(null, 'POST', '/api/orders/quote', { model: GLM, side: 'buy', type: 'market', qty: 1_000_000 })).s, 200); eq((await api(null, 'POST', '/api/swap/quote', { from: DS, to: GLM, qty: 1_000_000 })).s, 200)
for (const [m, p] of [['POST', '/api/orders'], ['GET', '/api/orders'], ['POST', '/api/swap'], ['POST', '/api/infer'], ['POST', '/api/withdrawals'], ['GET', '/api/withdrawals'], ['GET', '/api/loops'], ['GET', '/api/activity'], ['POST', '/api/deposits/verify'], ['GET', '/api/rentals/mine']]) eq((await api(null, m, p, m === 'POST' ? {} : undefined)).s, 401, p)
ok('visitors can read prices and offers, nothing else')
const [a, b] = await Promise.all(['a', 'b'].map(async (x) => (await must(null, 'POST', '/api/auth/dev', { name: x + run })).token))
await must(a, 'POST', '/api/faucet'); await must(b, 'POST', '/api/faucet'); eq((await api(a, 'POST', '/api/faucet')).j.code, 'too_soon'); ok('login and faucet')

const ws = new WebSocket(B.replace('http', 'ws') + '/api/ws'); let pushes = 0; ws.onmessage = () => pushes++; await new Promise((r, x) => { ws.onopen = r; ws.onerror = x })
const idem = { 'idempotency-key': 'order-' + run }
const o1 = await must(a, 'POST', '/api/orders', { model: DS, side: 'buy', type: 'market', qty: 5_000_000 }, idem), o2 = await must(a, 'POST', '/api/orders', { model: DS, side: 'buy', type: 'market', qty: 5_000_000 }, idem); assert.deepEqual(o1, o2)
const s = await must(a, 'POST', '/api/orders', { model: DS, side: 'sell', type: 'limit', price: 550_000, qty: 1_000_000 }); assert.ok(s.resting)
eq((await must(b, 'GET', `/api/markets/${DS}`)).book.asks[0].price, 550_000); const f = await must(b, 'POST', '/api/orders', { model: DS, side: 'buy', type: 'market', qty: 1_000_000 }); eq(f.value, 550_000)
const race = await Promise.all(Array.from({ length: 12 }, () => api(b, 'POST', '/api/orders', { model: GLM, side: 'buy', type: 'market', qty: 20_000_000 }))); eq(race.filter((r) => r.s === 200).length, 4); ok('spot, idempotency, and 12 concurrent orders cannot overspend')
const q = await must(a, 'POST', '/api/swap/quote', { from: DS, to: GLM, qty: 1_000_000 }); await must(a, 'POST', '/api/swap', { from: DS, to: GLM, qty: 1_000_000, minOut: q.out }); ok('swap')
await new Promise((r) => setTimeout(r, 200)); assert.ok(pushes >= 4, `ws ${pushes}`); ws.close(); ok('realtime prices over WebSocket')

const m = { model: DS, messages: [{ role: 'user', content: 'hello secret' }] }, { envelope, key } = await sealRequest(cfg.seal.publicKey, cfg.seal.kid, m), sealed = await must(b, 'POST', '/api/infer', envelope)
assert.ok(!JSON.stringify(sealed).includes('hello')); const ans = await openResponse(key, cfg.seal.kid, sealed.sealed); assert.ok(ans.content && ans.charged.charged > 0); eq((await must(b, 'GET', '/api/me')).balances[DS].available, 1_000_000 - ans.charged.charged); console.log(`   real AI: ${ans.live}`); ok('encrypted chat')

const ro = await must(a, 'POST', '/api/rentals/offers', { model: DS, qty: 500_000, hours: 1, priceUsd: 10_000 }); await must(b, 'POST', `/api/rentals/offers/${ro.id}/rent`); eq((await must(b, 'GET', '/api/me')).rented[DS], 500_000)
const lo = await must(a, 'POST', '/api/loans/offers', { model: DS, qty: 500_000, days: 1, interestBps: 100 }), ln = await must(b, 'POST', `/api/loans/offers/${lo.id}/borrow`); await must(b, 'POST', `/api/loans/${ln.id}/repay`); ok('rentals and loans')
await must(ADMIN, 'POST', '/api/admin/vault/test', { amountUsd: 5_000_000 }); const pos = await must(a, 'POST', '/api/positions', { model: DS, side: 'long', size: 1_000_000 }); eq((await api(a, 'POST', `/api/positions/${pos.id}/close`)).j.code, 'too_soon'); ok('long/short')

const lp = await must(a, 'POST', '/api/loops', { name: 'agent', model: GLM, dailyUsd: 1_000_000 }); await must(a, 'POST', `/api/loops/${lp.loop.id}/fund`, { amountUsd: 1_000_000 }); eq((await api(b, 'POST', `/api/loops/${lp.loop.id}/withdraw`, { amountUsd: 1 })).s, 404)
const c = await api(lp.key, 'POST', '/v1/chat/completions', { messages: m.messages, max_tokens: 50 }); eq(c.s, 200); assert.ok(Number(c.h.get('x-tokens-charged')) > 0)
const st = await fetch(B + '/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${lp.key}` }, body: JSON.stringify({ messages: m.messages, stream: true }) }), body = await st.text(); assert.ok(body.includes('data: [DONE]')); eq((await api('sk-loop-fake', 'POST', '/v1/chat/completions', { messages: m.messages })).s, 401)
await new Promise((r) => setTimeout(r, 300)); const nk = await must(a, 'POST', `/api/loops/${lp.loop.id}/rotate-key`); eq((await api(lp.key, 'POST', '/v1/chat/completions', { messages: m.messages })).s, 401); eq((await api(nk.key, 'POST', '/v1/chat/completions', { messages: m.messages })).s, 200); ok('Loop: agent API, streaming, key rotation')

const w = privateKeyToAccount(generatePrivateKey()), sign = async (t, acc, signer) => { const x = await must(t, 'POST', '/api/wallets/nonce'); return api(t, 'POST', '/api/wallets/link', { address: acc.address, nonce: x.nonce, signature: await signer.signMessage({ message: x.message }) }) }
eq((await sign(a, w, privateKeyToAccount(generatePrivateKey()))).j.code, 'bad_signature'); eq((await sign(a, w, w)).s, 200); eq((await sign(b, w, w)).j.code, 'taken')
if (cfg.chain.treasury) eq((await sign(a, { address: cfg.chain.treasury }, w)).j.code, 'treasury_wallet')
const wd = await must(a, 'POST', '/api/withdrawals', { address: w.address, amountUsd: 1_000_000 }); eq((await api(b, 'POST', '/api/withdrawals', { address: w.address, amountUsd: 10_000 })).s, 404); await must(ADMIN, 'POST', `/api/admin/withdrawals/${wd.id}/reject`); ok('link wallet and operator rejects withdrawal')

const dr = (t, method, params) => api(t, 'POST', '/api/dev/rpc', { method, params }), wait = (ms) => new Promise((r) => setTimeout(r, ms)), T = cfg.chain
const pay = async (acc, nonce, amount) => (await dr(a, 'eth_sendRawTransaction', [await acc.signTransaction({ type: 'eip1559', chainId: T.id, to: T.usdg, data: transferData(T.treasury, amount), nonce, gas: 80_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n })])).j.result
eq((await dr(a, 'dev_pay', [w.address, 1])).s, 404); await dr(a, 'dev_fund', [w.address]); eq((await must(a, 'GET', `/api/wallets/${w.address}/balance`)).usdg, 20_000_000); eq((await api(b, 'GET', `/api/wallets/${w.address}/balance`)).s, 404)
const before = (await must(a, 'GET', '/api/me')).balances.USD.available, tx = await pay(w, 0, 5_000_000), v = (t, h) => api(t, 'POST', '/api/deposits/verify', { txHash: h }); eq((await v(a, tx)).j.code, 'tx_pending'); await wait(3_200)
eq((await v(b, tx)).j.code, 'no_deposit'); await Promise.all([v(a, tx), v(a, tx), v(a, tx)]); assert.ok((await v(a, tx)).j.already); eq((await must(a, 'GET', '/api/me')).balances.USD.available, before + 5_000_000)
const big = await pay(w, 1, 900_000_000), out = await must(a, 'POST', '/api/withdrawals', { address: w.address, amountUsd: 2_000_000 }), paid = async (method, params) => (await (await fetch('http://127.0.0.1:8546', { method: 'POST', body: JSON.stringify({ id: 1, method, params }) })).json()).result
const wrong = await paid('dev_pay', [w.address, 1_999_999]), right = await paid('dev_pay', [w.address, 2_000_000]); await wait(3_200); eq((await v(a, big)).j.code, 'tx_failed')
const mark = (h) => api(ADMIN, 'POST', `/api/admin/withdrawals/${out.id}/paid`, { txHash: h }); eq((await mark(wrong)).j.code, 'mismatch'); eq((await mark(right)).s, 200); eq((await must(a, 'GET', '/api/withdrawals'))[0].status, 'paid'); eq((await must(a, 'GET', '/api/me')).balances.USD.available, before + 3_000_000); ok('deposit and withdraw on the simulated chain, no double spend')
// The owner wallet of the local version is the well-known public test key.
const COIN = '0x000000000000000000000000000000000000c011', boss = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'), o = (await must(null, 'POST', '/api/auth/dev', { name: 'owner' })).token
const see = async () => (await must(null, 'GET', '/api/config')).notice, ask = (address, t = o) => api(t, 'POST', '/api/owner/coin/check', { address }), post = async (address, signer, t = o) => { const x = await ask(address); assert.equal(x.s, 200, JSON.stringify(x.j)); return api(t, 'POST', '/api/owner/coin', { nonce: x.j.nonce, signature: await signer.signMessage({ message: x.j.message }) }) }
assert.ok(!JSON.stringify(cfg).includes('TEST')); eq(cfg.notice.coin, null); eq((await api(null, 'POST', '/api/owner/coin/check', { address: COIN })).s, 401); eq((await ask(COIN, a)).s, 403); eq((await ask(COIN)).s, 403); eq((await must(o, 'GET', '/api/me')).owner, false)
eq((await sign(o, boss, boss)).s, 200); eq((await must(o, 'GET', '/api/me')).owner, true); eq((await must(a, 'GET', '/api/me')).owner, false)
eq((await ask(w.address)).j.code, 'no_contract'); eq((await ask(T.treasury)).j.code, 'wrong_address'); eq((await ask('0x12')).j.code, 'invalid')
eq((await post(COIN, w)).j.code, 'bad_signature'); { const x = await ask(COIN); eq((await api(a, 'POST', '/api/owner/coin', { nonce: x.j.nonce, signature: await boss.signMessage({ message: x.j.message }) })).s, 403) } eq((await see()).coin, null)
const lk = await must(o, 'POST', '/api/wallets/nonce'); eq((await api(o, 'POST', '/api/owner/coin', { nonce: lk.nonce, signature: await boss.signMessage({ message: lk.message }) })).j.code, 'bad_nonce')
const links = async (x, github, signer = boss) => { const r = await api(o, 'POST', '/api/owner/links/check', { x, github }); return r.s === 200 ? api(o, 'POST', '/api/owner/links', { nonce: r.j.nonce, signature: await signer.signMessage({ message: r.j.message }) }) : r }, soc = async () => (await must(null, 'GET', '/api/config')).social
eq((await api(null, 'POST', '/api/owner/links/check', {})).s, 401); eq((await api(a, 'POST', '/api/owner/links/check', {})).s, 403); const s0 = await soc()
for (const bad of ['https://evil.example/x', 'javascript:alert(1)', 'https://x.com.evil.example/a', 'a b', 'name\nGitHub: x']) { eq((await links(bad, '')).j.code, 'invalid', bad); eq((await links('', bad)).j.code, 'invalid', bad) }
eq((await links('@name', '', w)).j.code, 'bad_signature'); assert.deepEqual(await soc(), s0); eq((await links('@name', 'github.com/name/repo/')).s, 200); assert.deepEqual(await soc(), { x: 'https://x.com/name', github: 'https://github.com/name/repo' }); eq((await links('', '')).s, 200); assert.deepEqual(await soc(), { x: null, github: null }); ok('only the owner wallet changes the site links')
const feed = new WebSocket(B.replace('http', 'ws') + '/api/ws'); let coin; feed.onmessage = (x) => (coin = JSON.parse(x.data).coin); await new Promise((r) => (feed.onopen = r)); await wait(200); eq(coin, null)
eq((await ask(COIN)).j.symbol, 'TEST'); eq((await post(COIN, boss)).s, 200); const live = await see(); eq(live.coin.toLowerCase(), COIN); eq(live.ticker, 'TEST'); await wait(200); eq(coin.ticker, 'TEST'); eq((await post('', boss)).s, 200); const gone = await see(); eq(gone.coin, null); eq(gone.ticker, null); feed.close(); ok('only the owner wallet publishes the coin, ticker hidden until then')
await must(ADMIN, 'POST', '/api/admin/pause', { on: true }); eq((await api(a, 'POST', '/api/orders', { model: DS, side: 'buy', type: 'market', qty: 1_000 })).j.code, 'paused'); await must(ADMIN, 'POST', '/api/admin/pause', { on: false }); ok('emergency pause')
const cors = async (o) => (await fetch(B + '/api/config', { headers: { origin: o } })).headers.get('access-control-allow-origin'); eq(await cors('http://localhost:5173'), 'http://localhost:5173'); eq(await cors('https://evil.example'), null); ok('CORS')
const ov = await must(ADMIN, 'GET', '/api/admin/overview'); assert.deepEqual(ov.audit, []); assert.ok(ov.profit >= 0); ok('ledger audit clean')
