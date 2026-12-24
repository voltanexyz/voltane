import { getAddress, isAddress } from 'viem'
import { devToken, requireAdmin, subject } from './auth.ts'
import { balances, chainReady, coinInfo, rpc, transfersIn } from './chain.ts'
import { closeAt, engineConfig, githubLink, missing, publicCoin, publicSocial, xLink, type Env } from './config.ts'
import type { Op, Result } from './durable.ts'
import { MODELS, modelById } from './models.ts'
import { loadServerKey, openRequest, SCHEME, sealResponse, type ServerKey } from './seal.ts'
import { plain, TONE } from './tone.ts'
import { complete, parseAsk, usageOf, usageOfStream } from './upstream.ts'
import { AppError, fail, randomHex, sha256, text } from './util.ts'
export { EngineDO } from './durable.ts'

const BODY_MAX = 600_000, CHAT_OUT = 1_024, LOOP_OUT = 4_096
let sealKey: Promise<ServerKey> | undefined

async function body(req: Request): Promise<any> {
  if (Number(req.headers.get('content-length') ?? 0) > BODY_MAX) fail('too_long', 'Request is too large', 413)
  const t = await req.text()
  if (t.length > BODY_MAX) fail('too_long', 'Request is too large', 413)
  try { const j = JSON.parse(t || '{}'); if (j && typeof j === 'object' && !Array.isArray(j)) return j } catch { /* handled below */ }
  return fail('invalid', 'The request body must be JSON')
}
const num = (s: string) => { const n = Number(s); return Number.isSafeInteger(n) && n > 0 ? n : fail('not_found', 'Not found', 404) }

function publicConfig(e: Env, key: ServerKey, stored?: string, links?: string) {
  const c = engineConfig(e), end = closeAt(e), coin = publicCoin(e, stored)
  return {
    app: e.APP_NAME, env: e.ENV, ready: missing(e).length === 0,
    auth: { mode: e.ENV === 'local' ? 'dev' : 'privy', privyAppId: e.PRIVY_APP_ID ?? null },
    chain: { id: Number(e.CHAIN_ID ?? 0), usdg: e.TOKEN_ADDRESS ?? null, treasury: e.TREASURY ?? null },
    features: { deposits: chainReady(e), faucet: c.faucet > 0, faucetUsd: c.faucet, positions: c.positions, loopOnchain: !!e.LOOP_XPUB && chainReady(e) },
    limits: { users: c.maxUsers, requestsPerDay: c.dailyRequests, maxTokens: CHAT_OUT, suggestedMaxDepositUsd: Number(e.DEPOSIT_MAX_USD ?? 2) },
    seal: { kid: key.kid, publicKey: key.publicKey, scheme: SCHEME },
    social: publicSocial(e, links),
    models: MODELS.map(({ id, name, maker, list, floor }) => ({ id, name, maker, list, floor })),
    // The terms are on /info, linked from the deposit form and the landing FAQ.
    notice: {
      limited: end > 0, closed: end > 0 && Date.now() >= end, coin: coin?.address ?? null, ticker: coin?.ticker ?? null,
      text: end ? 'This service is a limited run, and the closing date is not final. It could close within days of launch, or be extended. At closing, all credits are bought back at the floor price and balances are returned. Any related coin has no use after that.' : 'Test version. Balances have no cash value.',
      privacy: 'Messages are encrypted from your device to this server. The server opens them in memory to pass them to the AI provider and does not store them. The server and the AI provider can technically process them.',
    },
  }
}

async function route(req: Request, e: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url), p = url.pathname.replace(/\/+$/, ''), k = `${req.method} ${p}`
  const stub = e.ENGINE.get(e.ENGINE.idFromName('main')) as unknown as { call(op: Op, args: unknown[], idem?: string): Promise<Result>; fetch(r: Request): Promise<Response>; verify(a: string, m: string, s: string): Promise<boolean> }
  const call = async (op: Op, ...args: unknown[]) => { const r = await stub.call(op, args); return r.ok ? r.data : fail(r.code, r.message, r.status) }
  const ok = (d: unknown) => Response.json(d ?? {})

  if (k === 'GET /health') return ok({ ok: true, missing: missing(e).length })
  const admin = p.startsWith('/api/admin/')
  if (admin) await requireAdmin(e, req)
  const need = missing(e)
  if (need.length && !(admin && k === 'GET /api/admin/overview')) fail('not_ready', 'The server is not fully configured yet', 503)
  if (admin) return ok(await adminRoute(k, req, e, call, need))

  const key = await (sealKey ??= loadServerKey(e.SEAL_PRIVATE_JWK!).catch((x) => { sealKey = undefined; throw x }))
  if (k === 'GET /api/config') { const [coin, links] = await Promise.all([call('coin'), call('links')]); return ok(publicConfig(e, key, coin, links)) }
  if (k === 'GET /api/markets') return ok(await call('markets'))
  if (k === 'GET /api/history') return ok(await call('history'))
  if (k === 'GET /api/ws') { if (req.headers.get('upgrade') !== 'websocket') fail('invalid', 'WebSocket required', 426); return stub.fetch(req) }
  if (k === 'POST /api/auth/dev') return ok({ token: await devToken(e, text((await body(req)).name, 'name', 30)) })

  // ----- agent API (OpenAI compatible) -----
  if (k === 'GET /v1/models') return ok({ object: 'list', data: MODELS.map((m) => ({ id: m.id, object: 'model', owned_by: m.maker })) })
  if (k === 'POST /v1/chat/completions') {
    const token = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? fail('bad_key', 'Invalid API key', 401)
    const b = await body(req), ask = parseAsk(b, LOOP_OUT, 400_000)
    const h = await call('holdLoop', await sha256(token), b.model, ask.est), m = modelById(h.model)!
    try {
      const r = await complete(e, m, ask, b.stream === true)
      if (b.stream === true) {
        const [out, meter] = r.res.body!.tee()
        ctx.waitUntil(usageOfStream(meter, ask).then((u) => call('settle', h.hold, u)))
        return new Response(out, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-live': String(r.live) } })
      }
      const j: any = await r.res.json(), s = await call('settle', h.hold, usageOf(j, ask))
      return Response.json({ ...j, model: m.id }, { headers: { 'x-live': String(r.live), 'x-tokens-charged': String(s.charged) } })
    } catch (err) { await call('settle', h.hold, 0); throw err }
  }

  // ----- read only data for visitors who are not logged in. No account ids, no balances. -----
  if (!req.headers.get('authorization')) {
    const hide = (rows: any[]) => rows.map(({ owner, lender, ...o }) => o)
    if (k === 'GET /api/rentals/offers') return ok(hide(await call('rentOffers')))
    if (k === 'GET /api/loans/offers') return ok(hide(await call('loanOffers')))
    if (k === 'POST /api/orders/quote') return ok(await call('orderQuote', 'guest', await body(req)))
    if (k === 'POST /api/swap/quote') return ok(await call('swapQuote', 'guest', await body(req)))
    if (k === 'POST /api/positions/quote') return ok(await call('positionQuote', await body(req)))
    const id = /^GET \/api\/markets\/([\w.-]+)$/.exec(k)?.[1]
    if (id) return ok(await call('market', id))
  }

  // ----- everything below requires login -----
  const me = await call('user', await subject(e, req))
  const idem = req.headers.get('idempotency-key')
  if (idem && !/^[\w-]{8,80}$/.test(idem)) fail('invalid', 'Invalid Idempotency-Key')
  const once = async (op: Op, ...args: unknown[]) => { const r = await stub.call(op, args, idem ? `${me}:${op}:${idem}` : undefined); return ok(r.ok ? r.data : fail(r.code, r.message, r.status)) }
  const seg = p.split('/').slice(2) // after /api
  // The owner is whoever linked the owner wallet, which already took a signature from it.
  const boss = /^0x[0-9a-fA-F]{40}$/.test(e.ADMIN_WALLET ?? '') ? e.ADMIN_WALLET!.toLowerCase() : null
  const owns = (m: any) => !!boss && m.wallets.some((w: any) => w.address === boss)
  if (p.startsWith('/api/owner/') && !owns(await call('me', me))) fail('forbidden', 'Only the owner wallet can do this', 403)

  switch (k) {
    case 'GET /api/me': { const m = await call('me', me); return ok({ ...m, owner: owns(m) }) }
    case 'GET /api/activity': return ok(await call('activity', me))
    case 'POST /api/faucet': return once('faucet', me)
    case 'GET /api/orders': return ok(await call('orders', me))
    case 'POST /api/orders': return once('placeOrder', me, await body(req))
    case 'POST /api/orders/quote': return ok(await call('orderQuote', me, await body(req)))
    case 'POST /api/swap/quote': return ok(await call('swapQuote', me, await body(req)))
    case 'POST /api/swap': return once('swap', me, await body(req))
    case 'GET /api/rentals/offers': return ok(await call('rentOffers'))
    case 'POST /api/rentals/offers': return once('offerRent', me, await body(req))
    case 'GET /api/rentals/mine': return ok(await call('myRentals', me))
    case 'GET /api/loans/offers': return ok(await call('loanOffers'))
    case 'POST /api/loans/offers': return once('offerLoan', me, await body(req))
    case 'GET /api/loans/mine': return ok(await call('myLoans', me))
    case 'GET /api/positions': return ok(await call('positions', me))
    case 'POST /api/positions/quote': return ok(await call('positionQuote', await body(req)))
    case 'POST /api/positions': return once('openPosition', me, await body(req))
    case 'GET /api/loops': return ok(await call('loops', me))
    case 'GET /api/withdrawals': return ok(await call('withdrawals', me))
    case 'POST /api/withdrawals': return once('withdraw', me, await body(req))
    case 'POST /api/loops': {
      const secret = `sk-loop-${randomHex(24)}`
      return ok({ loop: await call('createLoop', me, await body(req), await sha256(secret), secret.slice(-4)), key: secret })
    }
    case 'POST /api/infer': {
      const env = await body(req)
      if (env.v !== 1 || env.kid !== key.kid) fail('bad_seal', 'The encryption key changed, reload the page', 409)
      const o = await openRequest(key, env).catch(() => fail('bad_seal', 'The encrypted message could not be opened'))
      const said = o.body?.messages, ask = parseAsk({ ...o.body, messages: Array.isArray(said) && said.length ? [TONE, ...said] : said }, CHAT_OUT, 64_000), m = modelById(o.body.model) ?? fail('unknown_model', 'Unknown model', 404)
      const h = await call('holdUser', me, m.id, ask.est)
      try {
        const r = await complete(e, m, ask, false), j: any = await r.res.json()
        const content = j?.choices?.[0]?.message?.content
        if (typeof content !== 'string') fail('ai_unavailable', 'The AI gave no answer, try again', 502)
        const charged = await call('settle', h.hold, usageOf(j, ask))
        return ok({ sealed: await sealResponse(o.key, key.kid, { content: plain(content), charged, live: r.live }) })
      } catch (err) { await call('settle', h.hold, 0); throw err }
    }
    case 'POST /api/wallets/nonce': {
      const nonce = randomHex(16)
      return ok(await call('nonce', me, nonce, `${e.APP_NAME}: link this wallet to my account.\n\nThis is not a transaction and does not move any funds.\nSite: ${e.SITE_HOST || url.host}\nNetwork: ${e.CHAIN_ID}\nAccount: ${me}\nNonce: ${nonce}`))
    }
    case 'POST /api/wallets/link': {
      const b = await body(req), address = text(b.address, 'address', 42), signature = text(b.signature, 'signature', 200)
      // Deposits from the treasury to itself never credit anyone, so it must not act as a user wallet.
      if (address.toLowerCase() === e.TREASURY?.toLowerCase()) fail('treasury_wallet', 'This is the treasury wallet. Link a different wallet', 409)
      const message: string = await call('takeNonce', me, text(b.nonce, 'nonce', 64))
      if (!message.startsWith(`${e.APP_NAME}: link this wallet`)) fail('bad_nonce', 'The request expired, try again')
      if (!(await stub.verify(address, message, signature))) fail('bad_signature', 'The signature does not match')
      return ok(await call('linkWallet', me, address.toLowerCase()))
    }
    // Publishing the coin address takes a fresh signature over that exact address, so a stolen session is not enough.
    case 'POST /api/owner/coin/check': {
      const raw = (await body(req)).address, off = raw === ''
      let address = '', symbol: string | null = null
      if (!off) {
        const t = text(raw, 'address', 42)
        if (!isAddress(t, { strict: t !== t.toLowerCase() })) fail('invalid', 'This is not a valid address. Copy it again from the explorer')
        address = getAddress(t)
        if ([e.TREASURY, e.TOKEN_ADDRESS, boss].some((x) => x?.toLowerCase() === t.toLowerCase())) fail('wrong_address', 'This is the treasury, USDG, or owner address, not the coin')
        symbol = (await coinInfo(e, address)).symbol
      }
      const nonce = randomHex(16), what = off ? 'remove the coin address' : 'publish the coin address'
      const n = await call('nonce', me, nonce, `${e.APP_NAME}: ${what}.\n\nCoin: ${off ? 'none' : address}\n\nThis is not a transaction and does not move any funds.\nSite: ${e.SITE_HOST || url.host}\nNetwork: ${e.CHAIN_ID}\nAccount: ${me}\nNonce: ${nonce}`)
      return ok({ ...n, address, symbol, ticker: e.COIN_TICKER ?? null })
    }
    case 'POST /api/owner/coin': {
      const b = await body(req), signature = text(b.signature, 'signature', 200), message: string = await call('takeNonce', me, text(b.nonce, 'nonce', 64))
      const coin = /^Coin: (none|0x[0-9a-fA-F]{40})$/m.exec(message)?.[1] ?? fail('bad_nonce', 'The request expired, try again')
      if (!(await stub.verify(boss!, message, signature))) fail('bad_signature', 'The signature is not from the owner wallet')
      return ok(await call('setCoin', coin === 'none' ? '' : coin))
    }
    // Site links follow the same rule: a wrong link can send visitors to a fake account.
    case 'POST /api/owner/links/check': {
      const b = await body(req), x = xLink(String(b.x ?? '')) ?? fail('invalid', 'This is not a valid X link or username'), github = githubLink(String(b.github ?? '')) ?? fail('invalid', 'This is not a valid GitHub link')
      const nonce = randomHex(16)
      return ok({ ...await call('nonce', me, nonce, `${e.APP_NAME}: set the site links.\n\nX: ${x || 'none'}\nGitHub: ${github || 'none'}\n\nThis is not a transaction and does not move any funds.\nSite: ${e.SITE_HOST || url.host}\nAccount: ${me}\nNonce: ${nonce}`), x, github })
    }
    case 'POST /api/owner/links': {
      const b = await body(req), signature = text(b.signature, 'signature', 200), message: string = await call('takeNonce', me, text(b.nonce, 'nonce', 64))
      const m = /^X: (\S+)\nGitHub: (\S+)$/m.exec(message) ?? fail('bad_nonce', 'The request expired, try again'), v = (s: string) => s === 'none' ? '' : s
      if (!(await stub.verify(boss!, message, signature))) fail('bad_signature', 'The signature is not from the owner wallet')
      return ok(await call('setLinks', v(m[1]), v(m[2])))
    }
    // Bridge to the simulated chain. Only exists on a local machine.
    case 'POST /api/dev/rpc': {
      const b = await body(req)
      if (e.ENV !== 'local' || !/^http:\/\/127\.0\.0\.1:/.test(e.RPC_URL ?? '') || !['eth_getTransactionCount', 'eth_sendRawTransaction', 'dev_fund'].includes(b.method)) fail('not_found', 'Not found', 404)
      return ok({ result: await rpc(e, b.method, b.params) })
    }
    case 'POST /api/deposits/verify': {
      const treasury = e.TREASURY?.toLowerCase() ?? '', ts = await transfersIn(e, (await body(req)).txHash)
      let credited = 0, already = false
      for (const t of ts) {
        const r = await call('recordTransfer', t, treasury)
        if (r.target === `user:${me}`) { credited += r.credited; already ||= r.credited === 0 }
      }
      if (!credited && !already) fail('no_deposit', 'This transaction has no deposit from a wallet linked to your account')
      return ok({ credited, already })
    }
  }
  const [a, b, c, d] = seg, m = req.method
  if (m === 'GET' && a === 'markets' && b && !c) return ok(await call('market', b))
  if (m === 'GET' && a === 'wallets' && b && c === 'balance' && !d) {
    if (!chainReady(e)) fail('disabled', 'Deposits are not enabled yet', 403)
    if (!(await call('me', me)).wallets.some((w: any) => w.address === b.toLowerCase())) fail('not_found', 'Wallet is not linked', 404)
    return ok(await balances(e, b.toLowerCase()))
  }
  if (m === 'DELETE' && a === 'orders' && b && !c) return once('cancelOrder', me, num(b))
  if (a === 'rentals' && b === 'offers' && c) { if (m === 'DELETE' && !d) return once('cancelRentOffer', me, num(c)); if (m === 'POST' && d === 'rent') return once('rent', me, num(c)) }
  if (a === 'loans' && b === 'offers' && c) { if (m === 'DELETE' && !d) return once('cancelLoanOffer', me, num(c)); if (m === 'POST' && d === 'borrow') return once('borrow', me, num(c)) }
  if (a === 'loans' && m === 'POST' && c === 'repay') return once('repay', me, num(b))
  if (a === 'positions' && m === 'POST' && c === 'close') return once('closePosition', me, num(b))
  if (a === 'loops' && b) {
    const id = num(b)
    if (m === 'PATCH' && !c) return ok(await call('updateLoop', me, id, await body(req)))
    if (m === 'DELETE' && !c) return once('deleteLoop', me, id)
    if (m === 'POST' && c === 'fund') return once('fundLoop', me, id, (await body(req)).amountUsd)
    if (m === 'POST' && c === 'withdraw') return once('defundLoop', me, id, (await body(req)).amountUsd)
    if (m === 'POST' && c === 'rotate-key') { const s = `sk-loop-${randomHex(24)}`; await call('rotateKey', me, id, await sha256(s), s.slice(-4)); return ok({ key: s }) }
  }
  return fail('not_found', 'Not found', 404)
}

async function adminRoute(k: string, req: Request, e: Env, call: (op: Op, ...a: unknown[]) => Promise<any>, need: string[]) {
  switch (k) {
    case 'GET /api/admin/overview': {
      const o = await call('overview')
      let onchain: any = null
      if (chainReady(e)) try {
        const loops = await call('loopAddresses'), all = await Promise.all([e.TREASURY!, ...loops.map((l: any) => l.address)].slice(0, 40).map(async (address) => ({ address, ...(await balances(e, address)) })))
        const usdg = all.reduce((s, x) => s + x.usdg, 0)
        onchain = { usdg, surplus: usdg - o.required, addresses: all }
      } catch { onchain = { error: 'Cannot reach the RPC' } }
      return { missing: need, ...o, onchain }
    }
    case 'POST /api/admin/pause': return call('pause', (await body(req)).on === true)
    case 'POST /api/admin/vault/test': return call('testVault', (await body(req)).amountUsd)
    case 'POST /api/admin/deposits/assign': { const b = await body(req); return call('assignTransfer', String(b.tx).toLowerCase(), Number(b.log), String(b.target)) }
    case 'POST /api/admin/purge': return call('purge', (await body(req)).confirm)
  }
  const w = /^POST \/api\/admin\/withdrawals\/(\d+)\/(reject|paid)$/.exec(k)
  if (!w) return fail('not_found', 'Not found', 404)
  const id = Number(w[1])
  if (w[2] === 'reject') return call('rejectWithdrawal', id)
  const row = await call('withdrawal', id), treasury = e.TREASURY?.toLowerCase()
  const hits = (await transfersIn(e, (await body(req)).txHash)).filter((t) => t.from === treasury && t.to === row.address && t.amount === row.amount)
  // Two equal withdrawals can be paid in one transaction: use the first unused transfer.
  for (const t of hits) try { return await call('payWithdrawal', id, t) } catch (x) { if (!(x instanceof AppError && x.code === 'used')) throw x }
  return fail(hits.length ? 'used' : 'mismatch', hits.length ? 'This transfer was already used' : 'No treasury transfer matches this exact address and amount', 409)
}

export default {
  async fetch(req: Request, e: Env, ctx: ExecutionContext): Promise<Response> {
    const origin = req.headers.get('origin') ?? '', allowed = (e.ALLOWED_ORIGINS ?? '').split(',').map((x) => x.trim())
    const cors: Record<string, string> = allowed.includes(origin) ? { 'access-control-allow-origin': origin, vary: 'Origin', 'access-control-allow-headers': 'authorization, content-type, idempotency-key', 'access-control-allow-methods': 'GET, POST, PATCH, DELETE' } : {}
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    let res: Response
    try { res = await route(req, e, ctx) } catch (x) {
      const err = x instanceof AppError ? x : (console.error('unexpected', x), new AppError('internal', 'Something went wrong on the server', 500))
      const msg = { error: err.message, code: err.code }
      res = Response.json(new URL(req.url).pathname.startsWith('/v1/') ? { error: { message: err.message, code: err.code, type: 'api_error' } } : msg, { status: err.status })
    }
    if (res.status === 101) return res
    res = new Response(res.body, res)
    for (const [h, v] of Object.entries({ ...cors, 'x-content-type-options': 'nosniff', 'strict-transport-security': 'max-age=31536000', 'referrer-policy': 'no-referrer' })) res.headers.set(h, v)
    if (!res.headers.has('cache-control')) res.headers.set('cache-control', 'no-store')
    return res
  },
} satisfies ExportedHandler<Env>
