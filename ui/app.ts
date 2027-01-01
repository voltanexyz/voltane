import { LIT, SEGMENTS } from './lib/segments'
import { openResponse, sealRequest } from '../client/seal.ts'
import { transferData, type Bridge, type Wal } from './bridge.ts'
import { copyText } from './lib/copy.ts'
/// <reference lib="dom" />
type J = any
const $ = (id: string) => document.getElementById(id)!
type Kid = Node | string | number | null | undefined | false | Kid[]
/** All text goes through textContent, so user or AI content is never parsed as HTML. */
function h(tag: string, p: J = {}, ...kids: Kid[]): any {
  const [t, ...c] = tag.split('.'), e: any = document.createElement(t || 'div'); if (c.length) e.className = c.join(' ')
  for (const k in p) k.startsWith('on') ? (e[k] = p[k]) : k in e && k !== 'list' ? (e[k] = p[k]) : e.setAttribute(k, p[k])
  e.append(...(kids.flat(9) as any[]).filter((x) => x !== null && x !== undefined && x !== false)); return e
}
const usd = (m: number, d = 2) => (m < 0 ? '-$' : '$') + (Math.abs(m) / 1e6).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: Math.max(d, 4) })
const price = (m: number) => '$' + (m / 1e6).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 4 })
const tok = (n: number) => n >= 1e6 ? (n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 3 }) + 'M' : n.toLocaleString('en-US')
const when = (t: number) => new Date(t).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' })

let bridge: Bridge | undefined
let cfg: J, me: J, markets: J[] = [], token = sessionStorage.getItem('t') ?? '', timer: any, picked = ''
/** What a visitor sees before connecting: the same pages with zero balances. */
const my = (): J => me ?? { id: '', balances: Object.fromEntries(['USD', ...cfg.models.map((m: J) => m.id)].map((k) => [k, { available: 0, locked: 0 }])), rented: {}, wallets: [], requestsLeft: cfg.limits.requestsPerDay, faucetNextAt: 0 }
/** Private lists are empty until login. */
const own = (p: string): Promise<J> => token ? get(p) : Promise.resolve([])
const mod = (id: string) => cfg.models.find((m: J) => m.id === id)
const nm = (id: string) => id === 'USD' ? 'USD' : mod(id)?.name ?? id

async function api(method: string, path: string, body?: J, once = false): Promise<J> {
  if (token && bridge?.token) token = (await bridge.token()) ?? '' // Privy refreshes the token itself
  const r = await fetch(path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...(once ? { 'idempotency-key': crypto.randomUUID() } : {}) }, body: body && JSON.stringify(body) }).catch(() => { throw new Error('Cannot reach the server') })
  const j = await r.json().catch(() => ({ error: 'The server sent an unreadable response' }))
  if (r.status === 401 && token && path !== '/v1/chat/completions') { token = ''; sessionStorage.removeItem('t'); go() }
  if (!r.ok) throw Object.assign(new Error(j.error?.message ?? j.error), { code: j.code }); return j
}
const get = (p: string) => api('GET', p)
function toast(m: string, bad = false) { const p = h(bad ? 'p.bad' : 'p', {}, m); $('toast').append(p); setTimeout(() => p.remove(), 4500) }
/** Runs an account action. Visitors are asked to connect first. */
async function act(btn: HTMLButtonElement | null, fn: () => Promise<any>, done?: string) {
  if (!token) return void openConnect(true)
  if (btn) btn.disabled = true
  try { const r = await fn(); if (done) toast(done); await sync(); return r ?? true } catch (e: any) { toast(e.message, true) } finally { if (btn) btn.disabled = false }
}
const btn = (label: string, fn: (b: HTMLButtonElement) => any, cls = '') => h('button' + cls, { type: 'button', onclick: (e: any) => fn(e.currentTarget) }, label)
const field = (label: string, el: any) => h('label', {}, label, el)
const numIn = (v: string, step = 'any') => h('input', { type: 'number', min: '0', step, value: v, inputMode: 'decimal' })
const models = (v?: string) => { const s = h('select', {}, cfg.models.map((m: J) => h('option', { value: m.id }, m.name))); if (v) s.value = v; return s }
const micro = (el: any) => Math.round(Number(el.value) * 1e6)
const svg = (d: string, o = {}) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI!, 'path'); for (const [k, v] of Object.entries({ width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', ...o })) s.setAttribute(k, String(v)); p.setAttribute('d', d); s.append(p); return s }
const LOGO = { x: 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z',
  github: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12' }
const social = () => (['x', 'github'] as const).map((k) => { const n = k === 'x' ? 'X' : 'GitHub', i = svg(LOGO[k], { width: k === 'x' ? 24 : 22, height: k === 'x' ? 24 : 22, fill: 'currentColor', stroke: 'none' }), u = cfg.social?.[k]
  return u ? h('a.icon', { href: u, target: '_blank', rel: 'noopener noreferrer', 'aria-label': n }, i) : h('button.icon', { type: 'button', 'aria-label': n, onclick: () => toast(`Our ${n} account is coming soon`) }, i) })
/** Amount shown like the dispenser display on the landing page. */
const readout = (text: string, unit: string) => {
  const ns = 'http://www.w3.org/2000/svg', make = (t: string, a: Record<string, string>) => { const e = document.createElementNS(ns, t); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); return e }
  return h('div.lcd', {}, h('div', {}, h('span', {}, unit), h('div.digits', { role: 'img', 'aria-label': text }, [...text.replace(/[$,]/g, '')].map((c) => {
    const s = make('svg', { viewBox: c === '.' ? '0 0 7 36' : '-2 0 25 36', 'aria-hidden': 'true' })
    if (c === '.') s.append(make('rect', { x: '1', y: '31', width: '4', height: '4' }))
    else { const g = make('g', { transform: 'skewX(-4) translate(2 0)' }); for (const [k, v] of Object.entries(SEGMENTS)) g.append(make('polygon', { points: v, opacity: LIT[c]?.includes(k) ? '1' : '0.07' })); s.append(g) }
    return s
  }))))
}
/** Empty state: one sentence and, if needed, one action. */
const empty = (text: string, action?: Kid) => h('div.empty', {}, h('p', {}, text), action)
/** Simple tabs: one visible panel at a time. */
function tabs(items: [string, any][]) { const w = h('div.seg'); items.forEach(([l, el], i) => { el.hidden = !!i; w.append(h('button', { type: 'button', 'aria-pressed': String(!i), onclick: (e: any) => { [...w.children].forEach((x: any, j) => { const on = x === e.currentTarget; x.setAttribute('aria-pressed', String(on)); items[j][1].hidden = !on }) } }, l)) }); return [w, ...items.map((x) => x[1])] }
function chart(m: J) {
  const pts = [...m.history, { ts: Date.now(), price: m.mark }], y = (p: number) => 146 - ((p - m.floor) / (m.list - m.floor)) * 142, d = pts.map((p: J, i: number) => `${i ? 'L' : 'M'}${(i / Math.max(1, pts.length - 1)) * 600} ${y(p.price)}`).join('')
  const o = { viewBox: '0 0 600 150', preserveAspectRatio: 'none', role: 'img', 'aria-hidden': 'false', 'aria-label': `${m.name} price from ${price(pts[0].price)} to ${price(m.mark)}` }, s = svg(d, o), f = s.firstElementChild!.cloneNode() as Element
  s.firstElementChild!.setAttribute('vector-effect', 'non-scaling-stroke'); f.setAttribute('d', `${d}L600 150L0 150Z`); f.setAttribute('stroke', 'none'); f.setAttribute('fill', 'currentColor'); f.setAttribute('fill-opacity', '.08'); s.prepend(f)
  return h('div.chart', {}, s, h('p', {}, h('span', {}, `Buyback ${price(m.floor)}`), h('span', {}, `Issue ${price(m.list)}`)))
}
const table = (head: string[], rows: Kid[][], none: string | Node) => rows.length ? h('div.scroll' + (head.length > 4 || !head.at(-1) ? '.stack' : ''), {}, h('table', {}, h('thead', {}, h('tr', {}, head.map((x) => h('th', {}, x)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', head[i] ? { 'data-l': head[i] } : {}, c))))))) : typeof none === 'string' ? h('p.dim', { style: 'margin:0' }, none) : none
/** Test versions say so on every page. The terms are on /info, linked from the deposit form and the landing FAQ. */
const notice = () => cfg.notice.live ? '' : h('p.notice', {}, cfg.notice.text)
const small = () => matchMedia('(max-width:860px)').matches
const head = (t: string, s: string) => h('div.head', {}, h('div', {}, h('h1', {}, t), h('p.dim', {}, s)), notice())
const line = (a: string, b: Kid) => h('div', {}, h('span', {}, a), h('b', {}, b))
function band(m: J) { const at = (p: number) => ((p - m.floor) / (m.list - m.floor)) * 100; return h('div.band', { title: `Buyback ${price(m.floor)}, issue ${price(m.list)}` }, h('i', { style: `left:${at(m.bid)}%;right:${100 - at(m.ask)}%` }), h('u', { style: `left:${at(m.mark)}%` })) }
function live(q: () => Promise<Kid>, box: HTMLElement, inputs: any[]) {
  let t: any, n = 0
  const run = () => { clearTimeout(t); t = setTimeout(async () => { const k = ++n; let out: Kid; try { out = await q() } catch (e: any) { out = h('span.down', {}, e.message) } if (k === n) box.replaceChildren(...[out].flat(9).filter(Boolean) as any) }, 180) }
  inputs.forEach((i) => i.addEventListener('input', run)); run(); return run
}

function strip() {
  drawLand()
  $('strip').replaceChildren(...markets.map((m) => { const old = $('strip').querySelector(`[data-m="${m.id}"]`) as any
    return h('div.tick' + (old && old.dataset.p !== `${m.mark}${m.bid}${m.ask}` ? '.hit' : ''), { 'data-m': m.id, 'data-p': `${m.mark}${m.bid}${m.ask}` }, h('span', {}, m.name), h('b.num', {}, price(m.mark)), band(m)) }))
}
let synced = 0
/** Periodic refresh. Skipped while the tab is hidden (saves server quota) or while someone is filling in a form. */
function idle() { if (token && !document.hidden && Date.now() - synced > 10_000 && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '')) sync().catch(() => {}) }
async function sync() { if (!token) return; synced = Date.now(); me = await get('/api/me'); who(); refresh?.() }
function who() {
  if (document.querySelector('#acct:popover-open')) return
  if (!me) return void $('who').replaceChildren(h('button.connect', { type: 'button', onclick: () => openConnect() }, 'Connect Wallet'))
  const a: string | undefined = bridge?.wallets?.[0]?.address ?? me.wallets?.[0]?.address, pop = h('div', { id: 'acct', popover: 'auto' }, h('p', {}, h('small.dim', {}, a ? 'Connected wallet' : (cfg.env === 'mainnet' ? 'Account' : 'Test account')), h('br'), h('b', {}, a ? short(a) : 'No wallet')),
    a && h('button', { type: 'button', onclick: async () => { try { await copyText(a); toast('Address copied') } catch { toast('Copy failed', true) } pop.hidePopover() } }, 'Copy address'), h('a', { href: '/balance', onclick: () => pop.hidePopover() }, 'Deposit and withdraw'), me.owner && h('a', { href: '/admin', onclick: () => pop.hidePopover() }, 'Admin'), h('button', { type: 'button', onclick: () => { pop.hidePopover(); leave() } }, 'Sign out'))
  const b = h('button.acct', { type: 'button', 'aria-label': 'Account', 'aria-haspopup': 'true', onclick: () => { const r = b.getBoundingClientRect(); pop.style.top = `${r.bottom + 8}px`; pop.style.left = `${Math.max(12, r.right - 240)}px` } }, h('b.num', {}, usd(me.balances.USD.available)), h('span', {}, a ? short(a) : (cfg.env === 'mainnet' ? 'Account' : 'Test account'))); b.setAttribute('popovertarget', 'acct')
  $('who').replaceChildren(b, pop)
}
/** Stays censored until the coin address is published. */
const ticker = () => !cfg.notice.coin ? h('strong', { 'aria-label': 'Ticker hidden until launch' }, '$****') : cfg.notice.ticker && h('strong', {}, `$${cfg.notice.ticker}`)
function contract() {
  const ca: string | null = cfg.notice.coin
  return h('div.ca', {}, h('b', {}, 'CA'), ticker(), ca ? h('code', { title: ca }, `${ca.slice(0, 8)}…${ca.slice(-6)}`) : h('span', {}, 'Coin not launched yet'),
    ca && h('button', { type: 'button', 'aria-label': 'Copy CA', onclick: async () => { try { await copyText(ca); toast('CA copied') } catch { toast('Copy failed', true) } } }, 'Copy'))
}
function foot() {
  const s = NET[cfg.chain.id]?.scan, ex = (l: string, a: string | null) => a && s ? h('a', { href: `${s}/address/${a}`, target: '_blank', rel: 'noopener noreferrer' }, l) : null, to = (l: string, p: string) => h('a', { href: `/${p}` }, l)
  const col = (label: string, links: Kid[]) => h('nav', { 'aria-label': label }, h('h2', {}, label), links)
  $('foot').replaceChildren(h('div.fg', {},
    h('div.fi', {}, h('a.brand', { href: '/' }, h('img', { src: '/logo.svg', alt: '', width: 32, height: 32 }), h('b', {}, cfg.app)), h('p', {}, 'The filling station for AI tokens on X Layer. Buy by the million, use what you need, sell the rest.'), h('div.fc', {}, contract(), h('div.social', {}, social()))),
    col('Product', [to('Chat', 'chat'), to('Market', 'market'), to('Rent & lend', 'lend'), cfg.features.positions && to('Long / short', 'positions')]),
    col('Wallet', [to('Deposit and withdraw', 'balance'), to('Loop for agents', 'loop'), ex('Treasury', cfg.chain.treasury), ex('USDG contract', cfg.chain.usdg)]),
    col('Learn', [to('Prices', 'prices'), to('How it works', 'how'), to('FAQ', 'faq'), to('Info and risks', 'info')])),
    h('div.fb', {}, h('p', {}, `© ${new Date().getFullYear()} ${cfg.app}.${cfg.notice.live ? '' : ' ' + cfg.notice.text}`), h('p', {}, `${NET[cfg.chain.id]?.name ?? 'Network'}. Not affiliated with OKX or Paxos.`),
      h('button.link', { type: 'button', onclick: () => { scrollTo({ top: 0 }); document.querySelector<HTMLElement>('header .brand')?.focus({ preventScroll: true }) } }, 'Back to top')))
}
let refresh: (() => void) | undefined
async function leave() { authError = ''; const b = bridge; token = ''; me = null; sessionStorage.removeItem('t'); if (cfg.auth.mode === 'dev') bridge = undefined; go(); await b?.logout().catch(() => {}) }

// ---------- pages ----------
const chats: J[] = []
let draft = '' // survives the redraw after login
/** Splits fenced code out of a reply so it shows in its own box. */
const parts = (s: string): Kid[] => s.split(/```[^\n`]*\n?([\s\S]*?)(?:```|$)/).map((p, i) => i % 2 ? h('pre', {}, p.trimEnd()) : p.trim()).filter(Boolean)
function chat() {
  const phoneUi = small(), m = models(picked), log = h('div.log', { role: 'log', 'aria-label': 'Conversation' }), inp = h('textarea', { rows: 1, placeholder: 'Write a message', 'aria-label': 'Message' }), info = h('div.quote')
  const draw = () => { log.replaceChildren(...(chats.length ? chats.map((c) => h('div.msg' + (c.role === 'user' ? '.me' : ''), {}, ...(c.role === 'user' ? [c.content] : parts(c.content)), c.meta && h('small', {}, c.meta))) : [empty('Ask anything, or start with one of these.', h('div.chips', {}, ['Explain blockchain in simple terms', 'Write a caption for a coffee photo', 'Help me polish an email'].map((t) => btn(t, () => { inp.value = draft = t; inp.focus() }, '.alt'))))])); log.scrollTop = 1e9 }
  const send = async (b: HTMLButtonElement | null) => {
    const content = inp.value.trim(); if (!content || go_.disabled) return
    if (!token) return openConnect(true)
    draft = ''
    chats.push({ role: 'user', content }); inp.value = ''; const wait = { role: 'assistant', content: 'Waiting for a reply…' }; chats.push(wait); draw()
    const ok = await act(go_, async () => {
      const { envelope, key } = await sealRequest(cfg.seal.publicKey, cfg.seal.kid, { model: m.value, messages: chats.slice(0, -1).filter((c) => !c.bad).slice(-20).map(({ role, content }) => ({ role, content })) })
      const r = await openResponse(key, cfg.seal.kid, (await api('POST', '/api/infer', envelope)).sealed)
      Object.assign(wait, { content: r.content, meta: `${tok(r.charged.charged)} tokens${r.charged.fromRentals ? ', partly from rentals' : ''}${r.live ? '' : ' (test responder)'}` })
    })
    if (!ok) { chats.splice(-2); inp.value = draft = content } draw(); inp.focus()
  }
  const go_ = btn('Send', send); inp.value = draft; inp.oninput = () => { draft = inp.value }; inp.onkeydown = (e: any) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(null) } }
  refresh = () => { picked = m.value; const have = my().balances[m.value].available, rent = my().rented[m.value] ?? 0
    info.replaceChildren(line('Your credits', tok(have) + ' tokens'), line('Rented credits', tok(rent) + ' tokens'), line('Requests left today', String(my().requestsLeft))) }
  m.onchange = refresh; draw()
  return [head('Ask AI, pay per token', 'Messages are encrypted from your device to our server.'),
    h('div.two', {}, h('section.card.chat', {}, phoneUi && m, log, h('div.compose', {}, inp, go_)),
      h('aside.card', {}, !phoneUi && field('Model', m), info, h('div.stack', { style: 'gap:8px;margin-bottom:16px' }, btn('Buy 1M tokens', (b) => act(b, () => api('POST', '/api/orders', { model: m.value, side: 'buy', type: 'market', qty: 1e6 }, true), 'Credits added to your balance'), '.wide'), btn('Clear conversation', () => { chats.length = 0; draw() }, '.alt.wide')), h('small.dim', {}, cfg.notice.privacy + ' The conversation disappears when you close this page.')))]
}
function market() {
  const m = models(picked), board = h('section.card.prices.o3'), detail = h('section.card'), phoneUi = small(), flow = h(phoneUi ? 'section.card.o3' : 'div'), mine = h('section.card.o3'), qty = numIn('1'), pr = numIn('0.55', '0.001'), prL = field('Price per 1M tokens ($)', pr), q = h('div.quote', { 'aria-live': 'polite' })
  let side = 'buy', type = 'market'
  const seg = (opts: [string, string][], set: (v: string) => void) => { const w = h('div.seg.push'); opts.forEach(([v, l], i) => w.append(h('button', { type: 'button', 'aria-pressed': String(!i), onclick: (e: any) => { [...w.children].forEach((x: any) => x.setAttribute('aria-pressed', String(x === e.currentTarget))); set(v); run() } }, l))); return w }
  const body = () => ({ model: m.value, side, type, qty: micro(qty), ...(type === 'limit' ? { price: micro(pr) } : {}) })
  const s1 = seg([['buy', 'Buy'], ['sell', 'Sell']], (v) => (side = v)), s2 = seg([['market', 'Market'], ['limit', 'Limit']], (v) => { type = v; prL.hidden = v === 'market' }); prL.hidden = true
  const run = live(async () => { const x = await api('POST', '/api/orders/quote', body()); return [line(side === 'buy' ? 'Pay now' : 'Receive now', usd(x.value, 4)), line('Filled right away', tok(x.filled)), line('Waiting in the book', tok(x.resting))] }, q, [m, qty, pr])
  const submit = btn('Place order', (b) => act(b, () => api('POST', '/api/orders', body(), true), 'Order placed').then(run), '.wide')
  const to = models(cfg.models.find((x: J) => x.id !== m.value).id), sq = numIn('1'), sb = h('div.quote'); let out = 0
  const srun = live(async () => { out = 0; const x = await api('POST', '/api/swap/quote', { from: m.value, to: to.value, qty: micro(sq) }); out = x.out; return line('You get', `${tok(x.out)} ${nm(to.value)}`) }, sb, [m, to, sq])
  refresh = async () => { picked = m.value
    board.replaceChildren(h('h2', {}, 'Prices'), table(['Model', 'Buyback', 'Range', 'Issue', '24h volume'], markets.map((x) => [h('button.link', { type: 'button', onclick: () => { m.value = x.id; m.dispatchEvent(new Event('input')); refresh!() } }, x.name), price(x.floor), band(x), price(x.list), tok(x.volume24h)]), 'No prices yet'))
    const [d, os] = await Promise.all([get(`/api/markets/${m.value}`), own('/api/orders')]), bk = (r: J[], e: string) => table(['Price', 'Tokens'], r.slice(0, 8).map((x) => [price(x.price), tok(x.qty)]), e)
    detail.replaceChildren(h('h2', {}, d.name), readout(price(d.mark), 'US dollars per million tokens'), chart(d), ...(phoneUi ? [] : [flow]))
    flow.replaceChildren(h('h2', phoneUi ? {} : { style: 'margin-top:28px' }, 'Order book'), h('div.book', {}, h('div', {}, h('b.up', {}, 'Bids'), bk(d.book.bids, 'Empty')), h('div', {}, h('b.down', {}, 'Asks'), bk(d.book.asks, 'Empty'))), h('h2', { style: 'margin-top:28px' }, 'Recent trades'), table(['Time', 'Side', 'Price', 'Tokens'], d.trades.slice(0, 8).map((t: J) => [when(t.ts), h('span.' + (t.side === 'buy' ? 'up' : 'down'), {}, t.side === 'buy' ? 'Buy' : 'Sell'), price(t.price), tok(t.qty)]), 'No trades yet'))
    const open = os.filter((o: J) => o.status === 'open')
    mine.replaceChildren(h('h2', {}, 'Your open orders'), table(['Model', 'Side', 'Price', 'Remaining', ''], open.map((o: J) => [nm(o.model), o.side === 'buy' ? 'Buy' : 'Sell', price(o.price), tok(o.remaining), btn('Cancel', (b) => act(b, () => api('DELETE', `/api/orders/${o.id}`), 'Order cancelled'), '.alt')]), 'None yet. Limit orders wait here until they fill.')) }
  m.addEventListener('input', () => refresh!())
  return [head('Buy, sell, and swap credits', 'Prices move between the buyback price and the issue price.'),
    h('div.two', {}, h('div.stack', {}, detail, phoneUi && flow, board, mine), h('div.stack', {}, h('section.card', {}, h('h2', {}, 'Order'), s1, s2, field('Model', m), field('Amount (million tokens)', qty), prL, q, submit),
      h('section.card', {}, h('h2', {}, 'Swap between models'), h('p.dim', {}, 'From the model selected above.'), field('To', to), field('Amount (million tokens)', sq), sb, btn('Swap', (b) => act(b, () => api('POST', '/api/swap', { from: m.value, to: to.value, qty: micro(sq), minOut: Math.max(1, Math.floor(out * 0.99)) }, true), 'Credits swapped').then(srun), '.wide'))))]
}
function lend() {
  const [ro, lo, mr, ml] = [0, 0, 0, 0].map(() => h('div')), a = [models(), numIn('0.5'), numIn('24', '1'), numIn('0.10', '0.01')], b = [models(), numIn('0.5'), numIn('1', '1'), numIn('5')]
  refresh = async () => { const [r, l, x, y] = await Promise.all([get('/api/rentals/offers'), get('/api/loans/offers'), own('/api/rentals/mine'), own('/api/loans/mine')])
    ro.replaceChildren(table(['Model', 'Tokens', 'Duration', 'Price', ''], r.map((o: J) => [nm(o.model), tok(o.qty), o.hours < 48 ? `${o.hours} h` : `${Math.round(o.hours / 24)} days`, usd(o.price), me && o.owner === me.id ? btn('Remove', (k) => act(k, () => api('DELETE', `/api/rentals/offers/${o.id}`), 'Offer removed'), '.alt') : btn('Rent', (k) => act(k, () => api('POST', `/api/rentals/offers/${o.id}/rent`, {}, true), 'Rented credits are ready to use in Chat'))]), empty('No rentals yet. Have idle credits? List them with the Rent out form.')))
    lo.replaceChildren(table(['Model', 'Tokens', 'Term', 'Interest', 'Collateral', ''], l.map((o: J) => [nm(o.model), tok(o.qty), `${o.days} ${o.days === 1 ? 'day' : 'days'}`, `${o.bps / 100}%`, usd(o.collateral), me && o.lender === me.id ? btn('Remove', (k) => act(k, () => api('DELETE', `/api/loans/offers/${o.id}`), 'Offer removed'), '.alt') : btn('Borrow', (k) => act(k, () => api('POST', `/api/loans/offers/${o.id}/borrow`, {}, true), 'Loan added to your balance'))]), empty('No loans yet. Post the first offer with the Lend form.')))
    mr.replaceChildren(table(['Role', 'Model', 'Left', 'Ends', 'Status'], x.map((o: J) => [o.role === 'owner' ? 'Owner' : 'Renter', nm(o.model), tok(o.left), when(o.ends), o.status === 'active' ? 'Active' : 'Ended']), 'None yet.'))
    ml.replaceChildren(table(['Role', 'Model', 'To repay', 'Due', ''], y.map((o: J) => [o.role === 'lender' ? 'Lender' : 'Borrower', nm(o.model), tok(o.qty + o.interest), when(o.due), o.status !== 'active' ? (o.status === 'repaid' ? 'Repaid' : 'Defaulted') : o.role === 'borrower' ? btn('Repay', (k) => act(k, () => api('POST', `/api/loans/${o.id}/repay`, {}, true), 'Repaid, collateral returned')) : 'Active']), 'None yet.')) }
  return [head('Rent out or lend your credits', 'Rentals: unused tokens go back to the owner. Loans: the borrower locks 150% collateral.'),
    h('div.two', {}, h('div.stack', {}, h('section.card', {}, h('h2', {}, 'Offers'), tabs([['Rentals', ro], ['Loans', lo]])), h('section.card.o3', {}, h('h2', {}, 'Yours'), tabs([['Rentals', mr], ['Loans', ml]]))),
      h('section.card', {}, h('h2', {}, 'Post an offer'), tabs([['Rent out', h('div', {}, field('Model', a[0]), field('Amount (million tokens)', a[1]), field('Duration (hours)', a[2]), field('Total price ($)', a[3]), btn('Post rental offer', (k) => act(k, () => api('POST', '/api/rentals/offers', { model: a[0].value, qty: micro(a[1]), hours: Number(a[2].value), priceUsd: micro(a[3]) }, true), 'Rental offer posted'), '.wide'))], ['Lend', h('div', {}, field('Model', b[0]), field('Amount (million tokens)', b[1]), field('Term (days)', b[2]), field('Total interest (%)', b[3]), btn('Post loan offer', (k) => act(k, () => api('POST', '/api/loans/offers', { model: b[0].value, qty: micro(b[1]), days: Number(b[2].value), interestBps: Math.round(Number(b[3].value) * 100) }, true), 'Loan offer posted'), '.wide'))]])))]
}
function positions() {
  if (!cfg.features.positions) return [head('Long / short', 'The operator has turned this feature off.')]
  const m = models(picked), side = h('input', { type: 'hidden', value: 'long' }), dir = h('div.seg.push', {}, [['long', 'Long, price up'], ['short', 'Short, price down']].map(([v, l], i) => h('button', { type: 'button', 'aria-pressed': String(!i), onclick: (e: any) => { [...dir.children].forEach((x: any) => x.setAttribute('aria-pressed', String(x === e.currentTarget))); side.value = v; side.dispatchEvent(new Event('input')) } }, l))), size = numIn('5'), q = h('div.quote'), sl = h('input', { type: 'range', min: '0', max: '100', value: '75' }), res = h('div.quote', { 'aria-live': 'polite' }), list = h('section.card'), ch = h('section.card'); list.classList.add('o3'); m.addEventListener('input', () => refresh!()); let last: J
  const sim = () => { if (!last) return; const ex = last.floor + (last.list - last.floor) * Number(sl.value) / 100, p = (last.side === 'long' ? ex - last.entry : last.entry - ex) * last.size / 1e6 - last.fee; res.replaceChildren(line('If the price goes to', price(ex)), line('Result after fees', h('span.' + (p >= 0 ? 'up' : 'down'), {}, usd(p, 4)))) }
  const run = live(async () => { last = await api('POST', '/api/positions/quote', { model: m.value, side: side.value, size: micro(size) }); sim(); return [line('Entry price', price(last.entry)), line('Collateral (max loss)', usd(last.collateral, 4)), line('Max gain', usd(last.maxGain, 4)), line('Opening fee', usd(last.fee, 4))] }, q, [m, side, size]); sl.oninput = sim
  refresh = async () => { const ps = await own('/api/positions'); list.replaceChildren(h('h2', {}, 'Your positions'), table(['Model', 'Side', 'Size', 'Entry', 'Now', 'Result', ''], ps.map((p: J) => [nm(p.model), p.side === 'long' ? 'Long' : 'Short', tok(p.size), price(p.entry), price(p.exit ?? p.mark), h('span.' + (p.pnl >= 0 ? 'up' : 'down'), {}, usd(p.pnl, 4)), p.status === 'open' ? btn('Close', (b) => act(b, () => api('POST', `/api/positions/${p.id}/close`, {}, true), 'Position closed'), '.alt') : 'Closed']), empty('No positions yet. Try the price simulator first to see possible gains and losses.')))
    const d = await get(`/api/markets/${m.value}`); ch.replaceChildren(h('h2', {}, d.name), readout(price(d.mark), 'US dollars per million tokens'), chart(d)) }
  return [head('Go long or short', 'You see your maximum loss before opening. Positions can be closed after 10 minutes.'),
    h('div.two', {}, h('div.stack', {}, ch, list), h('section.card', {}, h('h2', {}, 'Open position'), dir, field('Model', m), field('Size (million tokens)', size), q, field('Drag to simulate a price', sl), res, btn('Open position', (b) => act(b, () => api('POST', '/api/positions', { model: m.value, side: side.value, size: micro(size), maxCollateral: Math.ceil((last.collateral + last.fee) * 1.02) + 1 }, true), 'Position opened').then(run), '.wide'), h('small.dim', {}, 'You can lose money. Only use what you can afford to lose.')))]
}
let fresh: J
function loops() {
  const list = h('div.stack'), n = h('input', { maxLength: 40, value: 'First agent' }), m = models(), d = numIn('1', '0.01'), kbox = h('div')
  const showKey = () => kbox.replaceChildren(...(fresh ? [h('section.card', {}, h('h2', {}, 'New API key'), h('p', {}, 'Copy it now. This key cannot be shown again.'), h('p.key', {}, fresh), h('p.key', {}, `Base URL: ${location.origin}/v1`), h('div.row', {}, btn('Copy key', async (b) => { await copyText(fresh); b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy key'), 1500) }),
    btn('Test this key', (b) => act(b, async () => { const r = await fetch('/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${fresh}`, 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'test' }], max_tokens: 50 }) }), j = await r.json(); if (!r.ok) throw new Error(j.error.message); toast(`The agent replied, ${r.headers.get('x-tokens-charged')} tokens used`) }), '.alt'), btn('Close', () => { fresh = null; showKey() }, '.alt')))] : [])); showKey()
  refresh = async () => { const ls = await own('/api/loops')
    list.replaceChildren(...(ls.length ? ls.map((l: J) => { const amt = numIn('1', '0.01'), cr = Object.entries(l.balances).filter(([k]) => k !== 'USD')
      return h('section.card', {}, h('h2', {}, l.name), h('div.quote', {}, line('Balance', usd(l.balances.USD ?? 0, 4)), cr.map(([k, v]) => line(nm(k), tok(v as number) + ' tokens')), line('Spent today', `${usd(l.spentToday, 4)} of ${usd(l.dailyUsd)}`), line('Model', nm(l.model)), line('Key', `…${l.keyHint}`)), l.address ? h('p.key', {}, `Fee receiving address (USDG): ${l.address}`) : h('p.dim', {}, 'The fee receiving address appears once the Loop key is set up.'),
        h('div.row.ops', {}, field('Amount ($)', amt), btn('Fund', (b) => act(b, () => api('POST', `/api/loops/${l.id}/fund`, { amountUsd: micro(amt) }, true), 'Loop funded')), btn('Withdraw', (b) => act(b, () => api('POST', `/api/loops/${l.id}/withdraw`, { amountUsd: micro(amt) }, true), 'Returned to your balance'), '.alt'), btn('Rotate key', (b) => act(b, async () => { fresh = (await api('POST', `/api/loops/${l.id}/rotate-key`)).key; showKey() }, 'The old key no longer works'), '.alt'), btn('Delete', (b) => confirm(`Delete ${l.name}? Its balance returns to your account.`) && act(b, () => api('DELETE', `/api/loops/${l.id}`), 'Loop deleted'), '.alt'))) }) : [h('section.card', {}, h('h2', {}, 'How agents use it'), h('p.dim', {}, 'Create a Loop, fund it, then paste its key into any agent that supports the OpenAI format.'), h('pre.key', {}, `curl ${location.origin}/v1/chat/completions \\\n  -H "Authorization: Bearer YOUR_LOOP_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"messages":[{"role":"user","content":"Hello"}]}'`), h('p.dim', { style: 'margin:0' }, 'The agent stops on its own when its balance or daily limit runs out.'))])) }
  return [head('Loop: a wallet for AI agents', 'Agents pay for AI from their own balance, within a daily limit you set.'), h('div.two', {}, h('div.stack', {}, kbox, list), h('section.card', {}, h('h2', {}, 'Create a Loop'), field('Name', n), field('Model', m), field('Daily limit ($)', d), btn('Create and get key', (b) => act(b, async () => { fresh = (await api('POST', '/api/loops', { name: n.value, model: m.value, dailyUsd: micro(d) })).key; showKey() }, 'Loop created'), '.wide')))]
}
const KIND: J = { faucet: 'Test balance', trade: 'Trade', issue: 'Bought from app', redeem: 'Sold to app', refund: 'Refund', order_lock: 'Order locked', order_cancel: 'Order cancelled', rent_offer: 'Rental offer', rent_cancel: 'Rental removed', rent_pay: 'Rental payment', rent_end: 'Rental ended', loan_offer: 'Loan offer', loan_cancel: 'Loan removed', loan_start: 'Loan received', loan_collateral: 'Collateral locked', loan_repay: 'Loan repayment', loan_release: 'Collateral returned', loan_default: 'Defaulted collateral', position_open: 'Position collateral', position_fee: 'Position fee', position_close: 'Position closed', position_gain: 'Position gain', loop_fund: 'Loop funded', loop_withdraw: 'Loop withdrawal', loop_drain: 'Loop deleted', infer_hold: 'Held for chat', infer_release: 'Unused chat hold returned', deposit: 'Deposit', withdraw_hold: 'Withdrawal', withdraw_reject: 'Withdrawal rejected', close_redeem: 'App closing' }
const NET: Record<number, { name: string; scan?: string }> = {
  196: { name: 'X Layer', scan: 'https://www.oklink.com/x-layer' },
  1952: { name: 'X Layer Testnet', scan: 'https://www.oklink.com/x-layer-testnet' },
  31337: { name: 'Local test network' },
}
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const copy = (v: string, label: string) => btn(label, async (b) => { try { await copyText(v); b.textContent = 'Copied' } catch { b.textContent = 'Copy failed' } setTimeout(() => (b.textContent = label), 1500) }, '.alt')
const txLink = (tx?: string) => { const s = NET[cfg.chain.id]?.scan; return !tx ? '' : s ? h('a', { href: `${s}/tx/${tx}`, target: '_blank', rel: 'noopener noreferrer' }, short(tx)) : short(tx) }

// Deposits sent but not credited yet. Stored so a reload does not lose them.
type Dep = { hash: string; amount: number }
const deps = (): Dep[] => { if (!me) return []; try { return JSON.parse(localStorage.getItem(`dep:${me.id}`) ?? '[]') } catch { return [] } }
const setDeps = (d: Dep[]) => localStorage.setItem(`dep:${me.id}`, JSON.stringify(d))
let tracking = false, depsChanged: (() => void) | undefined
async function track() {
  if (tracking || !me || !deps().length) return
  tracking = true
  try {
    for (const d of deps()) {
      let done = true
      try { const r = await api('POST', '/api/deposits/verify', { txHash: d.hash }, true); toast(r.credited ? `Deposit of ${usd(r.credited)} added to your balance` : 'This deposit was already added') } catch (e: any) {
        if (['tx_failed', 'no_deposit', 'invalid'].includes(e.code)) toast(e.message, true); else done = false // anything else: wait and retry
      }
      if (done && me) { setDeps(deps().filter((x) => x.hash !== d.hash)); await sync() }
    }
  } finally { tracking = false; depsChanged?.() }
}
const STATUS: J = { pending: 'Processing', paid: 'Sent', rejected: 'Rejected, balance returned' }

function wallet() {
  const bal = h('section.card'), actv = h('section.card.history.o4'), fau = h('section.card.o4'), wl = h('div'), wait = h('div', { 'aria-live': 'polite' }), wds = h('div')
  const on = cfg.features.deposits, closed = cfg.notice.closesAt && Date.parse(cfg.notice.closesAt) < Date.now(), net = NET[cfg.chain.id]?.name ?? `Network ${cfg.chain.id}`, max = cfg.limits.suggestedMaxDepositUsd * 1e6
  const from = h('select'), dAmt = numIn('1', '0.01'), to = h('select'), wAmt = numIn('1', '0.01'), hash = h('input', { placeholder: '0x…', autocomplete: 'off', spellcheck: false })
  const first = token ? 'Link a wallet first' : 'Connect your wallet first', linked = () => (my().wallets as J[]).map((w) => w.address as string), mine = (): Wal[] => token ? bridge?.wallets ?? [] : []
  const onchain: Record<string, J> = {}
  /** Refills the options without changing the current selection. */
  const fill = (s: any, list: string[], none: string) => { const v = s.value; s.replaceChildren(...(list.length ? list.map((a) => h('option', { value: a }, short(a))) : [h('option', { value: '' }, none)])); if (list.includes(v)) s.value = v; s.disabled = !list.length }
  const link = (w: Wal, b: HTMLButtonElement) => act(b, () => linkWal(w), 'Wallet linked to your account')
  const drawWallets = () => {
    const ln = linked(), my = mine(), all = [...new Set([...ln, ...my.map((w) => w.address)])]
    wl.replaceChildren(all.length ? table(['Wallet', 'USDG', 'OKB (gas)', ''], all.map((a) => { const w = my.find((x) => x.address === a), o = onchain[a]
      return [h('span', { title: a }, `${w?.label ?? 'Saved'} ${short(a)}`), o ? usd(o.usdg) : '…', o ? (Number(o.gasWei) / 1e18).toLocaleString('en-US', { maximumFractionDigits: 6 }) : '…',
        h('div.row', {}, !ln.includes(a) && w ? btn('Link', (b) => link(w, b)) : [copy(a, 'Copy address'), bridge?.fund && w && btn('Add test USDG', (b) => act(b, () => bridge!.fund!(a), 'Test wallet funded'), '.alt')])] }), '') : h('p.dim', {}, token ? 'No wallet yet.' : 'Connect your wallet to see its balance here.'))
    fill(from, ln.filter((a) => my.some((w) => w.address === a)), first); fill(to, ln, first); dep.disabled = !!token && from.disabled || !!closed; wd.disabled = !!token && to.disabled
    exp.hidden = !bridge?.exportKey
  }
  const drawDeps = () => wait.replaceChildren(...deps().map((d) => h('div.quote', {}, line(d.amount ? `Waiting for ${usd(d.amount)} to confirm` : 'Checking transaction', txLink(d.hash)), btn('Stop waiting', () => { setDeps(deps().filter((x) => x.hash !== d.hash)); drawDeps() }, '.alt'))))
  depsChanged = drawDeps
  const dep = btn('Send deposit', (b) => act(b, async () => {
    const amount = micro(dAmt), w = mine().find((x) => x.address === from.value)
    if (!w) throw new Error('Link a wallet first')
    if (!(amount >= 10_000)) throw new Error('The minimum deposit is $0.01')
    if (amount > max) throw new Error(`The limit per deposit is ${usd(max)}`)
    const o = await get(`/api/wallets/${w.address}/balance`)
    if (o.usdg < amount) throw new Error(`Not enough USDG in this wallet (${usd(o.usdg)})`)
    if (o.gasWei === '0') throw new Error('This wallet needs a little OKB on X Layer for gas')
    let tx: string
    try { tx = await w.send(cfg.chain.id, cfg.chain.usdg, transferData(cfg.chain.treasury, amount)) } catch (e: any) { throw new Error(e?.code === 4001 || /reject|denied|exited/i.test(e?.message ?? '') ? 'Transaction cancelled in your wallet' : `Transaction failed to send: ${String(e?.shortMessage ?? e?.message ?? e).slice(0, 160)}`) }
    setDeps([...deps(), { hash: tx.toLowerCase(), amount }]); drawDeps()
  }, 'Sent. Your balance updates once it confirms.'), '.wide')
  const wd = btn('Request withdrawal', (b) => act(b, () => api('POST', '/api/withdrawals', { address: to.value, amountUsd: micro(wAmt) }, true), 'Withdrawal requested'), '.wide')
  const check = btn('Check transaction', () => { if (!token) return openConnect(true); const v = hash.value.trim().toLowerCase(); if (!/^0x[0-9a-f]{64}$/.test(v)) return toast('A transaction hash is 0x followed by 64 characters', true); if (!deps().some((d) => d.hash === v)) setDeps([...deps(), { hash: v, amount: 0 }]); hash.value = ''; drawDeps(); track() }, '.alt')
  const exp = btn('Export Privy wallet key', (b) => act(b, () => bridge!.exportKey!()), '.alt')
  let balAt = 0
  refresh = async () => {
    drawWallets(); drawDeps()
    const [as, ws] = await Promise.all([own('/api/activity'), own('/api/withdrawals')]), cool = my().faucetNextAt > Date.now()
    bal.replaceChildren(h('h2', {}, 'USD balance'), readout(usd(my().balances.USD.available), 'US dollars available'), h('p.dim', { style: 'margin:6px 0 20px' }, my().balances.USD.locked ? `${usd(my().balances.USD.locked)} is locked` : 'Nothing is locked'), table(['Credits', 'Available', 'Locked'], Object.entries(my().balances).filter(([k]) => k !== 'USD').map(([k, v]: J) => [nm(k), k === 'USD' ? usd(v.available, 4) : tok(v.available), k === 'USD' ? usd(v.locked, 4) : tok(v.locked)]), ''))
    actv.replaceChildren(h('h2', {}, 'History'), table(['Time', 'Event', 'Amount'], as.slice(0, 40).map((x: J) => [when(x.ts), KIND[x.kind] ?? x.kind, h('span.' + (x.amount > 0 ? 'up' : 'down'), {}, (x.amount > 0 ? '+' : '') + (x.asset === 'USD' ? usd(x.amount, 4) : `${x.amount < 0 ? '-' : ''}${tok(Math.abs(x.amount))} ${nm(x.asset)}`))]), 'Nothing here yet.'))
    if (cfg.features.faucet) fau.replaceChildren(h('h2', {}, 'Test balance'), h('p.dim', {}, 'It has no cash value. You can claim once every 24 hours.'), h('button.wide', { type: 'button', disabled: cool, onclick: (e: any) => act(e.currentTarget, () => api('POST', '/api/faucet', {}, true), 'Test balance added') }, cool ? `Available again ${when(me.faucetNextAt)}` : `Claim ${usd(cfg.features.faucetUsd)}`))
    wds.replaceChildren(ws.length ? table(['Time', 'Amount', 'To', 'Status', 'Transaction'], ws.slice(0, 10).map((w: J) => [when(w.created), usd(w.amount), short(w.address), STATUS[w.status] ?? w.status, txLink(w.tx)]), '') : '')
    if (on && Date.now() - balAt > 3_000) { balAt = Date.now(); await Promise.all(linked().map(async (a) => { const o = await get(`/api/wallets/${a}/balance`).catch(() => null); if (o) onchain[a] = o })); drawWallets() }
  }
  const money = on ? [
    h('section.card' + (token && !my().wallets.length ? '' : '.o3'), {}, h('h2', {}, 'Wallet'), cfg.auth.mode === 'dev' && h('p', {}, 'This is the local version with a simulated wallet. OKX is not used here. ', h('a', { href: 'http://localhost:8790' }, 'Open the OKX version')), h('p.dim', {}, `Network: ${net}. Linking a wallet only asks for a signature. No funds move.`), wl, h('div.row', { style: 'margin-top:12px' }, token ? btn(bridge?.addLabel ?? 'Link wallet', () => bridge?.add(), '.alt') : btn('Connect Wallet', () => openConnect(), '.alt'), exp)),
    h('section.card', {}, h('h2', {}, 'Deposit USDG'), closed ? h('p', {}, 'The service has closed and no longer accepts deposits.') : [h('p.dim', {}, `Up to ${usd(max)} per deposit. Only deposit what you plan to use.`), h('p.dim', {}, 'Before you deposit, see the ', h('a', { href: '/info' }, 'Info page'), '.'), field('From wallet', from), field('Amount ($)', dAmt), dep], h('div', { style: 'margin-top:12px' }, wait),
      h('details', {}, h('summary', {}, 'Send manually or check a transaction'), h('p.dim', { style: 'margin-top:8px' }, `Send only USDG on ${net}, from a wallet linked above. Transfers straight from an exchange are not detected automatically.`), h('p.key', {}, cfg.chain.treasury), copy(cfg.chain.treasury, 'Copy deposit address'), h('div', { style: 'margin-top:12px' }, field('Transaction hash', hash)), check)),
    h('section.card', {}, h('h2', {}, 'Withdraw USDG'), h('p.dim', {}, 'The operator sends withdrawals by hand, so they are not instant. The amount is locked once requested.'), field('To wallet', to), field('Amount ($)', wAmt), h('div.row', { style: 'margin-bottom:12px' }, btn('Use full balance', () => { wAmt.value = String(my().balances.USD.available / 1e6) }, '.alt')), wd, h('div', { style: 'margin-top:12px' }, wds)),
  ] : h('section.card', {}, h('h2', {}, 'Deposit and withdraw'), h('p.dim', {}, 'Not enabled in this version.'))
  return [head('Balance and wallet', 'Everything going in and out of your account.'), h('div.two', {}, h('div.stack', {}, bal, money[0] ?? money, actv), h('div.stack', {}, on ? (money as any[]).slice(1) : '', cfg.features.faucet && fau))]
}
/** Open without login, so prospective users and coin buyers know the terms first. */
function info(): Kid[] {
  const s = NET[cfg.chain.id]?.scan, live = cfg.notice.live, end = cfg.notice.closesAt, real = cfg.env === 'mainnet', max = usd(cfg.limits.suggestedMaxDepositUsd * 1e6)
  const addr = (a: string | null, none: string) => !a ? none : h('div', {}, h('div.key', {}, s ? h('a', { href: `${s}/address/${a}`, target: '_blank', rel: 'noopener noreferrer' }, a) : a), h('div', { style: 'margin-top:8px' }, copy(a, 'Copy address')))
  const sec = (t: string, ...k: Kid[]) => h('section.card', {}, h('h2', {}, t), ...k), p = (t: string) => h('p', {}, t)
  return [head('Info and transparency', 'Read this before you deposit or buy the coin.'), h('div.two', {}, h('div.stack', {},
    sec('How long this service runs', p(end ? `${cfg.app} closes on ${new Date(end).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' })}, your local time.` : live ? `No closing date is set. ${cfg.app} is run by one operator and could still close. Updates will be posted here and on X.` : 'This is a test version. Balances here have no cash value.'),
      p('If it closes, all orders and positions are settled, AI credits are bought back at the buyback price, and withdrawals are created to your linked wallet. You can withdraw at any time before that.')),
    sec('Coin', h('p', {}, 'Ticker: ', ticker()), p(live || cfg.notice.coin ? 'The coin linked to this app is not needed to use it, and has no use if the service closes. It is not a share, not a claim on the treasury, and does not promise any profit.' : 'There is no coin for this test version yet.'), addr(cfg.notice.coin, live ? 'The coin address has not been announced. Ignore any coin that claims to be ours.' : '')),
    sec('Chat privacy', p(cfg.notice.privacy), p('Never send passwords, seed phrases, private keys, or personal data in chat.')),
    sec('Risks', p('The operator holds funds in the treasury and sends withdrawals by hand. You have to trust the operator for this.'), p('There has been no outside security audit.'), p(`The suggested limit is ${max} per deposit. Do not deposit money you cannot afford to lose.`))),
    h('div.stack', {},
      sec('Official addresses', p(`Network: ${NET[cfg.chain.id]?.name ?? cfg.chain.id}`), h('p.dim', {}, `Treasury${real ? '' : ' (test)'}`), addr(cfg.chain.treasury, 'Not set'), h('p.dim', { style: 'margin-top:16px' }, 'USDG contract'), addr(cfg.chain.usdg, 'Not set')),
      sec('Usage limits', h('div.quote', {}, line('Accounts', String(cfg.limits.users)), line('AI requests per account', `${cfg.limits.requestsPerDay} per day`), line('Chat reply length', `${tok(cfg.limits.maxTokens)} tokens`))),
      sec('Not an official product', p('This app is built independently. It is not made, backed, or endorsed by OKX, Paxos, or the makers of the AI models.'))))]
}
const linkWal = async (w: Wal) => { const n = await api('POST', '/api/wallets/nonce'); await api('POST', '/api/wallets/link', { address: w.address, nonce: n.nonce, signature: await w.sign(n.message) }) }
/** Owner only. The server checks every request; hiding the form here is just for clarity. */
function admin(): Kid[] {
  const box = h('section.card'), soc = h('section.card'), top = head('Admin', 'Coin address and links shown on the site.')
  let state = ''
  const draw = () => {
    soc.hidden = !token || !me.owner
    if (!token) return box.replaceChildren(h('h2', {}, 'Owner wallet only'), h('p.dim', {}, 'Connect the owner wallet to open this page.'), btn('Connect Wallet', () => openConnect()))
    const linked = me.wallets.map((w: J) => w.address), free = (bridge?.wallets ?? []).filter((w) => !linked.includes(w.address))
    if (!me.owner) return box.replaceChildren(h('h2', {}, 'Owner wallet only'), h('p.dim', {}, 'This account cannot open the admin page.'), h('div.stack', {}, free.map((w) => btn(`Verify ${short(w.address)}`, (b) => act(b, () => linkWal(w), 'Wallet verified')))))
    const now = cfg.notice.coin, inp = h('input', { placeholder: '0x…', autocomplete: 'off', spellcheck: false, maxLength: 42 }), out = h('div', { 'aria-live': 'polite' })
    const sign = async (path: string, n: J) => {
      const signers = bridge?.wallets ?? []; let err: any
      for (const w of signers.filter((x) => linked.includes(x.address))) try { const signature = await w.sign(n.message); await api('POST', path, { nonce: n.nonce, signature }); return } catch (e) { err = e; break }
      throw err ?? new Error('Select the owner wallet in OKX first')
    }
    const send = (b: HTMLButtonElement, address: string, done: string) => act(b, async () => { await sign('/api/owner/coin', await api('POST', '/api/owner/coin/check', { address })); await reload() }, done)
    const check = btn('Check address', (b) => act(b, async () => {
      const n = await api('POST', '/api/owner/coin/check', { address: inp.value.trim() }), same = n.symbol === n.ticker
      out.replaceChildren(h('div.quote', {}, line('Address', short(n.address)), line('Ticker on the contract', n.symbol ? `$${n.symbol}` : 'Could not be read'), line('Ticker on the site', n.ticker ? `$${n.ticker}` : 'Not set')),
        !same ? h('p.down', { role: 'alert' }, 'The two tickers do not match. Make sure this is really your coin.') : '',
        btn('Publish to everyone', (x) => send(x, n.address, 'The coin address is live'), '.wide'))
    }), '.alt.wide')
    inp.oninput = () => out.replaceChildren()
    box.replaceChildren(...[h('h2', {}, 'Coin address'), h('p.dim', {}, now ? 'Live on the site now:' : 'Nothing is published. Visitors see $**** until you publish the address.'), now && h('p.key', {}, now),
      field(now ? 'Replace with' : 'Contract address', inp), check, out, now && h('div', { style: 'margin-top:16px' }, btn('Remove from the site', (b) => confirm('Hide the coin address and ticker from everyone?') && send(b, '', 'The coin address is hidden'), '.alt'))].filter(Boolean) as any[])
    const link = (v: string | null, placeholder: string) => h('input', { value: v ?? '', placeholder, autocomplete: 'off', spellcheck: false, maxLength: 160 })
    const x = link(cfg.social.x, 'https://x.com/name'), gh = link(cfg.social.github, 'https://github.com/name/repo')
    soc.replaceChildren(h('h2', {}, 'Social links'), h('p.dim', {}, 'Leave a field empty and its icon says the account is coming soon.'), field('X', x), field('GitHub', gh),
      btn('Save links', (b) => act(b, async () => { await sign('/api/owner/links', await api('POST', '/api/owner/links/check', { x: x.value, github: gh.value })); await reload() }, 'The links are live'), '.wide'))
  }
  // Redraw only when something changed, so a background refresh does not wipe the form.
  refresh = () => { const s = JSON.stringify([!!token, me?.owner, cfg.notice.coin, cfg.social, me?.wallets?.length, bridge?.wallets?.map((w) => w.address)]); if (s !== state) { state = s; draw() } }
  return [top, h('div.two', {}, h('div.stack', {}, box), h('div.stack', {}, soc))]
}
/** Applies a newly published coin without a reload. */
function setCoin(c: J) { if (c === undefined || (c?.address ?? null) === cfg.notice.coin) return; cfg.notice.coin = c?.address ?? null; cfg.notice.ticker = c?.ticker ?? null; foot(); drawLand(); if (page() === 'info') go(); else if (page() === 'admin') refresh?.() }
function setSocial(s: J) {
  if (!s || JSON.stringify(s) === JSON.stringify(cfg.social)) return
  cfg.social = s; $('social').replaceChildren(...social()); document.querySelector('#nav .inmenu')?.replaceChildren(...social()); foot(); if (page() === 'admin') refresh?.()
}
const reload = async () => { const c = await get('/api/config'), n = c.notice; setCoin(n.coin ? { address: n.coin, ticker: n.ticker } : null); setSocial(c.social) }
const PAGES: Record<string, [string, () => Kid[]]> = { chat: ['Chat', chat], market: ['Market', market], lend: ['Rent & lend', lend], positions: ['Long / short', positions], loop: ['Loop', loops], balance: ['Balance', wallet], info: ['Info', info], admin: ['Admin', admin] }

let authError = '', busy = false, step = '', failed = ''
const phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
const OKX_GET = 'https://web3.okx.com/download'
const okxMark = () => h('span.mark', {}, svg('M4 4h5.3v5.3H4zM14.7 4H20v5.3h-5.3zM9.3 9.3h5.4v5.4H9.3zM4 14.7h5.3V20H4zM14.7 14.7H20V20h-5.3z', { width: 26, height: 26, fill: 'currentColor', stroke: 'none' }))
const dlg: HTMLDialogElement = h('dialog', { id: 'connect', 'aria-labelledby': 'connect-title' })
dlg.onclick = (e) => { if (e.target === dlg) dlg.close() }
document.body.append(dlg)
/** The wallet picker. Opens before OKX does, so nobody gets a surprise request. */
function openConnect(needed = false) { menu(false); if (!step) failed = ''; dlg.dataset.needed = needed ? '1' : ''; drawConnect(); if (!dlg.open) dlg.showModal() }
function drawConnect() {
  const b = bridge, dev = cfg.auth.mode === 'dev', err = b?.error ?? (authError || failed)
  const row = (label: string, note: string, p: J, tag = 'button') => h(tag + '.wallet', tag === 'button' ? { type: 'button', ...p } : p, okxMark(), h('span', {}, h('b', {}, label), h('small', {}, note)))
  const pick = (): Kid => {
    if (b?.error || (!b && authError)) return btn('Reload', () => location.reload(), '.wide')
    if (!b?.ready) return row('OKX Wallet', 'Getting ready…', { disabled: true })
    if (b.authed) return authError ? h('div.row', {}, btn('Try again', () => signedIn()), btn('Switch account', () => leave(), '.alt')) : row('OKX Wallet', 'Loading your account…', { disabled: true })
    if (step) return row('OKX Wallet', step, { disabled: true })
    if (b.hasOkx?.()) return row('OKX Wallet', 'Detected in this browser', { onclick: okxLogin })
    if (phone) return row('OKX Wallet', 'Open this page in the OKX app', { href: `${OKX_GET}?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${encodeURIComponent(location.href)}`)}` }, 'a')
    return [row('OKX Wallet', 'Not installed yet. Get the extension, then reload', { href: OKX_GET, target: '_blank', rel: 'noopener noreferrer' }, 'a'), btn('Use the OKX app on my phone', () => { dlg.close(); b.login?.() }, '.alt.wide')]
  }
  dlg.replaceChildren(h('div.top', {}, h('h2', { id: 'connect-title' }, dlg.dataset.needed ? 'Connect your wallet first' : 'Connect a wallet'), h('button.icon', { type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, svg('M6 6l12 12M18 6L6 18'))),
    h('p.dim', {}, dlg.dataset.needed ? 'You need to be logged in to do that.' : 'Choose a wallet to continue.'), err && h('p.down', { role: 'alert' }, err),
    h('div.stack', { style: 'gap:8px' }, ...[dev ? devForm() : pick()].flat(9) as any[]), h('small.dim', {}, step ? 'Nothing opened? Click the OKX icon in your browser toolbar.' : 'You only sign a message to log in. No funds move.'))
}
function devForm() {
  const n = h('input', { value: 'tester', maxLength: 30, autocomplete: 'username' })
  return h('form', { onsubmit: async (e: any) => { e.preventDefault(); failed = ''
    try { token = (await api('POST', '/api/auth/dev', { name: n.value })).token; sessionStorage.setItem('t', token); me = await get('/api/me'); await devWallet(n.value.trim() === 'owner'); if (cfg.features.faucet && !me.faucetNextAt) { await api('POST', '/api/faucet', {}); me = await get('/api/me') } dlg.close(); go() } catch (x: any) { failed = x.message; drawConnect() } } },
    field('Local version: use any name', n), h('button.wide', { type: 'submit' }, 'Sign in'))
}
async function okxLogin() {
  failed = ''; step = 'Approve the connection in OKX'; drawConnect()
  try { await bridge!.loginOkx!(() => { step = 'Now sign the message in OKX'; drawConnect() }) } catch (e: any) {
    failed = e?.code === 4001 || /reject|denied/i.test(e?.message ?? '') ? 'Login cancelled in OKX.' : e?.code === -32002 ? 'A request is still open. Click the OKX icon to continue.' : `Login failed: ${String(e?.message ?? e).slice(0, 160)}`
  } finally { step = ''; if (dlg.open) drawConnect() }
}
/** Called when Privy reports that the user is signed in. */
async function signedIn() {
  if (busy || !bridge?.authed) return
  busy = true; authError = ''
  try { token = (await bridge.token!()) ?? ''; if (!token) throw new Error('Your session is not ready yet, try again'); me = await get('/api/me') } catch (e: any) { token = ''; me = null; authError = e.message } finally { busy = false }
  if (!me) return dlg.open ? drawConnect() : toast(authError, true)
  if (dlg.open) { dlg.close(); toast('Wallet connected') }
  go()
}
function bridgeChanged() {
  if (cfg.auth.mode === 'dev') return void refresh?.()
  if (bridge!.authed && !token && !authError) return void signedIn()
  if (!bridge!.authed) authError = ''
  if (!bridge!.authed && token) { token = ''; me = null; go() } else if (token) refresh?.()
  if (dlg.open) drawConnect()
}
async function devWallet(owner = false) { const p = '/dev-wallet.js'; bridge = (await import(p)).start(me.id, async (method: string, params: unknown[]) => (await api('POST', '/api/dev/rpc', { method, params })).result, bridgeChanged, owner) }

// ---------- landing page (React, loaded only when needed) ----------
let landEl: HTMLElement | undefined, landDraw: ((p: J) => void) | undefined, landHist: J = {}
/** Clean addresses: /chat, /market, ... The server sends the same page for each one (public/_redirects). */
const page = () => location.pathname.replace(/^\/+|\/+$/g, '')
let shown = ''
function visit(path: string) { history.pushState(null, '', path); moved() }
function moved() { shown = page(); go(); $('main').focus({ preventScroll: true }); section() ? jump() : scrollTo(0, 0) }
/** Old links such as /#/chat still work. */
const oldLink = () => { const m = /^#\/(\w*)$/.exec(location.hash); if (m) history.replaceState(null, '', `/${m[1]}`); return !!m }
const SECTIONS = ['prices', 'uses', 'how', 'faq'], section = () => SECTIONS.find((x) => x === page())
const atLand = () => page() === '' || !!section()
function drawLand() {
  if (!landDraw || !atLand() || !markets.length) return
  landDraw({ cfg, markets, history: landHist, busy: false, action: token ? 'Open app' : 'Connect Wallet', onLogin: () => token ? visit('/chat') : openConnect() })
}
function landing() {
  if (!landEl) {
    landEl = h('div'); const p = '/landing.js'
    Promise.all([import(p), get('/api/history').catch(() => ({}))]).then(([x, y]) => { landHist = y; landDraw = x.start(landEl); drawLand(); setTimeout(jump, 80) }).catch(() => visit('/chat'))
  } else drawLand()
  return landEl!
}
const jump = () => { const s = section(); if (s) document.getElementById(s)?.scrollIntoView() }
const menu = (on: boolean) => { document.body.toggleAttribute('data-menu', on); $('menu').setAttribute('aria-expanded', String(on)) }

function go() {
  if (page() === 'login') { history.replaceState(null, '', token ? '/chat' : '/'); shown = page(); if (!token) openConnect() }
  menu(false)
  const land = atLand(); $('main').className = land ? 'landing' : ''; $('strip').hidden = land
  clearInterval(timer); refresh = undefined; depsChanged = undefined
  const k = Object.hasOwn(PAGES, page()) ? page() : 'chat'
  $('nav').replaceChildren(...Object.entries(PAGES).filter(([id]) => id !== 'admin' && (id !== 'positions' || cfg.features.positions)).map(([id, [l]]) => h('a', { href: `/${id}`, ...(id === k && !land ? { 'aria-current': 'page' } : {}) }, l)), h('div.social.inmenu', {}, social()))
  who()
  if (land && landEl?.parentNode === $('main')) return drawLand() // do not remount, the animation would replay
  $('main').replaceChildren(...((land ? [landing()] : PAGES[k][1]()).flat(9) as any[]))
  void Promise.resolve((refresh as (() => any) | undefined)?.()).catch(() => {})
  if (token) timer = setInterval(idle, 60_000)
}
let wsTry = 0
function socket() {
  const w = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`)
  w.onmessage = (e) => { const d = JSON.parse(e.data); markets = d.data; strip(); setCoin(d.coin); setSocial(d.social); wsTry = 0; if (page() === 'market' && token && !document.hidden) refresh?.() }
  w.onclose = () => setTimeout(socket, Math.min(60_000, 3_000 * 2 ** wsTry++) * (0.7 + Math.random() * 0.6))
}
try {
  cfg = await get('/api/config'); markets = await get('/api/markets'); picked = cfg.models[0].id
  document.title = cfg.app; document.querySelectorAll('[data-app]').forEach((x) => (x.textContent = cfg.app)); $('social').replaceChildren(...social()); foot()
  if (cfg.auth.mode === 'dev') { if (token) { me = await get('/api/me').catch(() => null); if (me) await devWallet() } }
  else {
    token = ''
    const p = '/privy/privy.js'
    import(p).then((x) => { bridge = x.start($('privy'), { appId: cfg.auth.privyAppId, chainId: cfg.chain.id, logo: `${location.origin}/logo.svg` }, bridgeChanged) })
      .catch(() => { authError = 'Login failed to load. Reload the page.'; if (dlg.open) drawConnect() })
  }
  setInterval(() => { if (token) track().catch(() => {}) }, 4_000)
  document.addEventListener('visibilitychange', idle)
  $('menu').onclick = () => menu(!document.body.hasAttribute('data-menu'))
  addEventListener('keydown', (e) => { if (e.key === 'Escape') menu(false) })
  addEventListener('click', (e: any) => { if (!e.target.closest('header')) menu(false) })
  strip(); socket(); oldLink(); shown = page()
  addEventListener('popstate', () => { if (page() !== shown) moved() })
  addEventListener('hashchange', () => { if (oldLink()) moved() })
  addEventListener('click', (e) => {
    const a = (e.target as Element).closest?.('a'), to = a?.getAttribute('href') ?? ''
    if (!a || a.target || !/^\/\w*$/.test(to) || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault(); to === location.pathname ? moved() : visit(to)
  })
  go()
} catch (e: any) { $('main').replaceChildren(h('section.card.login', {}, h('h1', {}, 'The server is not ready'), h('p', {}, e.message), btn('Try again', () => location.reload()))) }
