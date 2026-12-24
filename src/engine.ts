import type { EngineConfig } from './config.ts'
import { Ledger, USD, type Row, type Sql } from './ledger.ts'
import { MODELS, modelById, type Model } from './models.ts'
import { fail, int, qtyFor, randomHex, text, valueDown, valueUp } from './util.ts'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const MIN_QTY = 1_000, MAX_QTY = 10_000_000_000
const TWAP = 30 * MIN, POS_MIN_AGE = 10 * MIN, POS_FEE_BPS = 50
const HOLD_TTL = 10 * MIN

type Side = 'buy' | 'sell'
interface Plan { fills: { id: number; user: string; price: number; qty: number }[]; house: number; rest: number; value: number }
interface Actor { acct: string; owner: string }

export class Engine {
  sql: Sql; led: Ledger; cfg: EngineConfig; now: () => number
  constructor(sql: Sql, cfg: EngineConfig, now: () => number = Date.now) {
    this.sql = sql; this.cfg = cfg; this.now = now; this.led = new Ledger(sql, now)
  }

  // ---------- general ----------
  meta(k: string): string | undefined { return this.sql.all('SELECT v FROM meta WHERE k=?', k)[0]?.v }
  setMeta(k: string, v: string) { this.sql.all('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v) }
  private day() { return new Date(this.now()).toISOString().slice(0, 10) }
  private acct = (u: string) => `u:${u}`
  closed() { return this.cfg.closeAt > 0 && this.now() >= this.cfg.closeAt }
  private open() {
    if (this.closed()) fail('closed', 'The app has closed. Balances are being returned.', 403)
    if (this.meta('paused') === '1') fail('paused', 'The app is paused for now', 503)
  }
  private model(id: unknown): Model { return modelById(id) ?? fail('unknown_model', 'Unknown model', 404) }
  private qty(v: unknown) { return int(v, 'qty', MIN_QTY, MAX_QTY) }
  private row(q: string, ...p: any[]): Row { return this.sql.all(q, ...p)[0] ?? fail('not_found', 'Not found', 404) }
  private lastId() { return this.sql.all('SELECT last_insert_rowid() id')[0].id as number }

  /** Runs an action in one transaction; with a key, repeats return the first result. */
  run<T>(key: string | undefined, fn: () => T): T {
    return this.sql.tx(() => {
      if (key) {
        const old = this.sql.all('SELECT res FROM idem WHERE k=?', key)[0]
        if (old) return JSON.parse(old.res)
      }
      const res = fn()
      if (key) this.sql.all('INSERT INTO idem(k,res,ts) VALUES(?,?,?)', key, JSON.stringify(res ?? null), this.now())
      return res
    })
  }

  // ---------- user ----------
  user(subject: string): string {
    const u = this.sql.all('SELECT id FROM users WHERE subject=?', subject)[0]
    if (u) return u.id
    if (this.closed()) fail('closed', 'The app has closed', 403)
    if (this.sql.all('SELECT COUNT(*) n FROM users')[0].n >= this.cfg.maxUsers) fail('full', 'All user spots are taken', 403)
    const id = randomHex(8)
    this.sql.all('INSERT INTO users(id,subject,created) VALUES(?,?,?)', id, subject, this.now())
    return id
  }
  me(u: string) {
    const usr = this.row('SELECT * FROM users WHERE id=?', u)
    const balances: Record<string, { available: number; locked: number }> = {}
    for (const a of [USD, ...MODELS.map((m) => m.id)]) balances[a] = { available: this.led.bal(this.acct(u), a), locked: 0 }
    for (const r of this.sql.all(`SELECT asset, SUM(amount) s FROM balances WHERE owner=? AND acct NOT LIKE 'u:%' AND acct NOT LIKE 'loop:%' GROUP BY asset`, u))
      balances[r.asset].locked = r.s
    const rented: Record<string, number> = {}
    for (const r of this.activeRentals(u)) rented[r.model] = (rented[r.model] ?? 0) + this.led.bal(`rent:${r.id}`, r.model)
    return {
      id: u, balances, rented, wallets: this.sql.all('SELECT address, created FROM wallets WHERE user=? ORDER BY created DESC', u),
      faucetNextAt: usr.faucet_at ? usr.faucet_at + DAY : 0,
      requestsLeft: Math.max(0, this.cfg.dailyRequests - (usr.day === this.day() ? usr.requests : 0)),
    }
  }
  faucet(u: string) {
    this.open()
    if (!this.cfg.faucet) fail('disabled', 'The faucet is off', 403)
    const usr = this.row('SELECT faucet_at FROM users WHERE id=?', u)
    if (usr.faucet_at + DAY > this.now()) fail('too_soon', 'You can claim once every 24 hours', 429)
    this.sql.all('UPDATE users SET faucet_at=? WHERE id=?', this.now(), u)
    this.led.move('sys:faucet', this.acct(u), USD, this.cfg.faucet, 'faucet', '', u)
    return { credited: this.cfg.faucet }
  }
  activity(u: string) {
    const a = this.acct(u)
    return this.sql.all(`SELECT id, ts, kind, ref, asset, CASE WHEN too=? THEN amount ELSE -amount END amount FROM journal
      WHERE id IN (SELECT id FROM journal WHERE frm=? UNION SELECT id FROM journal WHERE too=?) ORDER BY id DESC LIMIT 100`, a, a, a)
  }

  // ---------- prices ----------
  private best(m: Model, side: Side): number | undefined {
    return this.sql.all(`SELECT price FROM orders WHERE status='open' AND model=? AND side=? ORDER BY price ${side === 'buy' ? 'DESC' : 'ASC'} LIMIT 1`, m.id, side)[0]?.price
  }
  private mid(m: Model) { return Math.round(((this.best(m, 'buy') ?? m.floor) + (this.best(m, 'sell') ?? m.list)) / 2) }
  /** 30-minute time-weighted average, so a brief order cannot move position prices. */
  mark(m: Model): number {
    const end = this.now(), start = end - TWAP
    const pts = this.sql.all('SELECT ts, price FROM marks WHERE model=? AND ts>? ORDER BY ts', m.id, start)
    const before = this.sql.all('SELECT price FROM marks WHERE model=? AND ts<=? ORDER BY ts DESC LIMIT 1', m.id, start)[0]
    let price = before?.price ?? Math.round((m.list + m.floor) / 2), t = start, sum = 0
    for (const p of pts) { sum += price * (p.ts - t); price = p.price; t = p.ts }
    return Math.round((sum + price * (end - t)) / TWAP)
  }
  private sample() {
    for (const m of MODELS) {
      const mid = this.mid(m)
      const last = this.sql.all('SELECT price FROM marks WHERE model=? ORDER BY ts DESC LIMIT 1', m.id)[0]
      if (last?.price !== mid) this.sql.all('INSERT OR REPLACE INTO marks(model,ts,price) VALUES(?,?,?)', m.id, this.now(), mid)
    }
  }
  markets() {
    return MODELS.map((m) => {
      const t = this.sql.all('SELECT COALESCE(SUM(qty),0) q FROM trades WHERE model=? AND ts>?', m.id, this.now() - DAY)[0]
      return { id: m.id, name: m.name, maker: m.maker, list: m.list, floor: m.floor, mark: this.mark(m), bid: this.best(m, 'buy') ?? m.floor, ask: this.best(m, 'sell') ?? m.list, volume24h: t.q }
    })
  }
  market(id: string) {
    const m = this.model(id)
    const side = (s: Side) => this.sql.all(`SELECT price, SUM(remaining) qty FROM orders WHERE status='open' AND model=? AND side=? GROUP BY price ORDER BY price ${s === 'buy' ? 'DESC' : 'ASC'} LIMIT 25`, m.id, s)
    return { ...this.markets().find((x) => x.id === id)!, book: { bids: side('buy'), asks: side('sell') },
      trades: this.sql.all('SELECT id, side, price, qty, ts FROM trades WHERE model=? ORDER BY id DESC LIMIT 50', m.id),
      history: this.sql.all('SELECT ts, price FROM marks WHERE model=? ORDER BY ts DESC LIMIT 200', m.id).reverse() }
  }

  /** Price history for the landing page. Contains no user data. */
  history() { return Object.fromEntries(MODELS.map((m) => [m.id, this.sql.all('SELECT ts, price FROM marks WHERE model=? ORDER BY ts DESC LIMIT 144', m.id).reverse()])) }

  // ---------- spot ----------
  /** Execution plan: order book first, the rest is issued or bought back by the app. `usd` = buying budget. */
  private plan(m: Model, side: Side, who: string, limit: number, qty: number, usd = Infinity): Plan {
    const opp = side === 'buy' ? 'sell' : 'buy'
    const book = this.sql.all(`SELECT id, user, price, remaining FROM orders WHERE status='open' AND model=? AND side=? AND user<>? AND price ${side === 'buy' ? '<=' : '>='} ?
      ORDER BY price ${side === 'buy' ? 'ASC' : 'DESC'}, id ASC`, m.id, opp, who, limit)
    const p: Plan = { fills: [], house: 0, rest: qty, value: 0 }
    let left = usd
    const cap = (price: number) => (left === Infinity ? p.rest : Math.min(p.rest, qtyFor(left, price)))
    for (const o of book) {
      const q = Math.min(o.remaining, cap(o.price))
      if (q <= 0) break
      const v = side === 'buy' ? valueUp(q, o.price) : valueDown(q, o.price)
      p.fills.push({ id: o.id, user: o.user, price: o.price, qty: q })
      p.rest -= q; p.value += v; left -= v
    }
    const edge = side === 'buy' ? m.list : m.floor
    if (p.rest > 0 && limit === edge) {
      p.house = cap(edge)
      p.rest -= p.house; p.value += side === 'buy' ? valueUp(p.house, edge) : valueDown(p.house, edge)
    }
    return p
  }
  private execute(m: Model, side: Side, a: Actor, p: Plan, ref: string) {
    for (const f of p.fills) {
      const esc = `ord:${f.id}`, maker = this.acct(f.user)
      if (side === 'buy') {
        this.led.move(a.acct, maker, USD, valueUp(f.qty, f.price), 'trade', ref, f.user)
        this.led.move(esc, a.acct, m.id, f.qty, 'trade', ref, a.owner)
      } else {
        this.led.move(a.acct, maker, m.id, f.qty, 'trade', ref, f.user)
        this.led.move(esc, a.acct, USD, valueDown(f.qty, f.price), 'trade', ref, a.owner)
      }
      this.sql.all(`UPDATE orders SET remaining=remaining-?, status=CASE WHEN remaining=? THEN 'filled' ELSE status END WHERE id=?`, f.qty, f.qty, f.id)
      const o = this.row('SELECT status FROM orders WHERE id=?', f.id)
      if (o.status === 'filled') this.led.move(esc, maker, USD, this.led.bal(esc, USD), 'refund', f.id, f.user) // rounding remainder
      this.trade(m, side, f.price, f.qty)
    }
    if (p.house > 0) {
      if (side === 'buy') {
        this.led.move(a.acct, 'sys:reserve', USD, valueUp(p.house, m.list), 'issue', ref)
        this.led.move('sys:issuer', a.acct, m.id, p.house, 'issue', ref, a.owner)
      } else {
        this.led.move(a.acct, 'sys:issuer', m.id, p.house, 'redeem', ref)
        this.led.move('sys:reserve', a.acct, USD, valueDown(p.house, m.floor), 'redeem', ref, a.owner)
      }
      this.trade(m, side, side === 'buy' ? m.list : m.floor, p.house)
    }
  }
  private trade(m: Model, side: Side, price: number, qty: number) {
    this.sql.all('INSERT INTO trades(model,side,price,qty,ts) VALUES(?,?,?,?,?)', m.id, side, price, qty, this.now())
  }
  private parseOrder(b: Row) {
    const m = this.model(b.model)
    const side: Side = b.side === 'buy' || b.side === 'sell' ? b.side : fail('invalid', 'side must be buy or sell')
    const type = b.type === 'limit' || b.type === 'market' ? b.type : fail('invalid', 'type must be limit or market')
    const edge = side === 'buy' ? m.list : m.floor
    return { m, side, type, qty: this.qty(b.qty), price: type === 'market' ? edge : int(b.price, 'price', m.floor, m.list) }
  }
  orderQuote(u: string, b: Row) {
    const o = this.parseOrder(b), p = this.plan(o.m, o.side, u, o.price, o.qty)
    const filled = o.qty - p.rest
    return { filled, resting: p.rest, value: p.value, average: filled ? Math.round((p.value / filled) * 1e6) : 0, fromBook: filled - p.house, fromApp: p.house }
  }
  placeOrder(u: string, b: Row) {
    this.open()
    const o = this.parseOrder(b)
    // Your own opposing orders are cancelled, so self-trading is impossible.
    for (const own of this.sql.all(`SELECT id FROM orders WHERE status='open' AND user=? AND model=? AND side<>? AND price ${o.side === 'buy' ? '<=' : '>='} ?`, u, o.m.id, o.side, o.price)) this.cancel(own.id)
    const p = this.plan(o.m, o.side, u, o.price, o.qty)
    this.sql.all('INSERT INTO orders(user,model,side,price,qty,remaining,status,created) VALUES(?,?,?,?,?,?,?,?)', u, o.m.id, o.side, o.price, o.qty, p.rest, p.rest ? 'open' : 'filled', this.now())
    const id = this.lastId()
    this.execute(o.m, o.side, { acct: this.acct(u), owner: u }, p, `order:${id}`)
    if (p.rest) {
      if (this.sql.all(`SELECT COUNT(*) n FROM orders WHERE user=? AND status='open'`, u)[0].n > 50) fail('too_many', 'You can have up to 50 open orders')
      this.led.move(this.acct(u), `ord:${id}`, o.side === 'buy' ? USD : o.m.id, o.side === 'buy' ? valueUp(p.rest, o.price) : p.rest, 'order_lock', id, u)
    }
    return { id, filled: o.qty - p.rest, resting: p.rest, value: p.value }
  }
  private cancel(id: number) {
    const o = this.row('SELECT * FROM orders WHERE id=?', id), a = o.side === 'buy' ? USD : o.model
    this.led.move(`ord:${id}`, this.acct(o.user), a, this.led.bal(`ord:${id}`, a), 'order_cancel', id, o.user)
    this.sql.all(`UPDATE orders SET status='cancelled' WHERE id=?`, id)
  }
  cancelOrder(u: string, id: number) {
    this.row(`SELECT id FROM orders WHERE id=? AND user=? AND status='open'`, id, u)
    this.cancel(id); return { id }
  }
  orders(u: string) { return this.sql.all(`SELECT * FROM orders WHERE user=? ORDER BY status='open' DESC, id DESC LIMIT 100`, u) }

  private swapPlan(u: string, b: Row) {
    const from = this.model(b.from), to = this.model(b.to)
    if (from.id === to.id) fail('invalid', 'Choose two different models')
    const qty = this.qty(b.qty)
    const sell = this.plan(from, 'sell', u, from.floor, qty)
    const buy = this.plan(to, 'buy', u, to.list, MAX_QTY, sell.value)
    return { from, to, qty, sell, buy, out: MAX_QTY - buy.rest }
  }
  swapQuote(u: string, b: Row) { const s = this.swapPlan(u, b); return { qty: s.qty, out: s.out, rate: s.out / s.qty } }
  swap(u: string, b: Row) {
    this.open()
    const s = this.swapPlan(u, b), min = int(b.minOut, 'minOut', 1, MAX_QTY)
    if (s.out < min) fail('slippage', 'The price changed, get a new quote', 409)
    const me = { acct: this.acct(u), owner: u }
    this.execute(s.from, 'sell', me, s.sell, 'swap'); this.execute(s.to, 'buy', me, s.buy, 'swap')
    return { qty: s.qty, out: s.out }
  }

  // ---------- rent & lease ----------
  private fits(ms: number) { if (this.cfg.closeAt && this.now() + ms > this.cfg.closeAt) fail('past_close', 'The term runs past the closing date') }
  rentOffers() { return this.sql.all(`SELECT *, CASE WHEN hours>=720 THEN 'lease' ELSE 'rent' END kind FROM rent_offers WHERE status='open' ORDER BY id DESC LIMIT 200`) }
  myRentals(u: string) {
    return this.sql.all('SELECT * FROM rentals WHERE owner=? OR renter=? ORDER BY id DESC LIMIT 100', u, u)
      .map((r) => ({ ...r, role: r.owner === u ? 'owner' : 'renter', left: r.status === 'active' ? this.led.bal(`rent:${r.id}`, r.model) : 0 }))
  }
  offerRent(u: string, b: Row) {
    this.open()
    const m = this.model(b.model), qty = this.qty(b.qty), hours = int(b.hours, 'hours', 1, 180 * 24), price = int(b.priceUsd, 'priceUsd', 1, 1e12)
    this.fits(hours * HOUR)
    this.sql.all(`INSERT INTO rent_offers(owner,model,qty,hours,price,status,created) VALUES(?,?,?,?,?,'open',?)`, u, m.id, qty, hours, price, this.now())
    const id = this.lastId()
    this.led.move(this.acct(u), `rof:${id}`, m.id, qty, 'rent_offer', id, u)
    return { id }
  }
  cancelRentOffer(u: string, id: number) {
    const o = this.row(`SELECT * FROM rent_offers WHERE id=? AND owner=? AND status='open'`, id, u)
    this.led.move(`rof:${id}`, this.acct(u), o.model, o.qty, 'rent_cancel', id, u)
    this.sql.all(`UPDATE rent_offers SET status='cancelled' WHERE id=?`, id)
    return { id }
  }
  rent(u: string, offer: number) {
    this.open()
    const o = this.row(`SELECT * FROM rent_offers WHERE id=? AND status='open'`, offer)
    if (o.owner === u) fail('own_offer', 'You cannot rent your own offer')
    this.fits(o.hours * HOUR)
    const t = this.now()
    this.sql.all(`INSERT INTO rentals(offer,owner,renter,model,qty,price,starts,ends,status) VALUES(?,?,?,?,?,?,?,?,'active')`, offer, o.owner, u, o.model, o.qty, o.price, t, t + o.hours * HOUR)
    const id = this.lastId()
    this.led.move(this.acct(u), this.acct(o.owner), USD, o.price, 'rent_pay', id, o.owner)
    this.led.move(`rof:${offer}`, `rent:${id}`, o.model, o.qty, 'rent_start', id, o.owner)
    this.sql.all(`UPDATE rent_offers SET status='taken' WHERE id=?`, offer)
    return { id, ends: t + o.hours * HOUR }
  }
  private activeRentals(u: string, model?: string) {
    return this.sql.all(`SELECT * FROM rentals WHERE renter=? AND status='active' AND ends>? ${model ? 'AND model=?' : ''} ORDER BY ends`, u, this.now(), ...(model ? [model] : []))
  }
  private endRental(id: number) {
    const r = this.row('SELECT * FROM rentals WHERE id=?', id)
    this.led.move(`rent:${id}`, this.acct(r.owner), r.model, this.led.bal(`rent:${id}`, r.model), 'rent_end', id, r.owner)
    this.sql.all(`UPDATE rentals SET status='ended' WHERE id=?`, id)
  }

  // ---------- loans ----------
  loanOffers() {
    return this.sql.all(`SELECT * FROM loan_offers WHERE status='open' ORDER BY id DESC LIMIT 200`)
      .map((o) => ({ ...o, collateral: this.collateral(this.model(o.model), o.qty), interest: Math.ceil((o.qty * o.bps) / 10_000) }))
  }
  private collateral(m: Model, qty: number) { return valueUp(Math.ceil(qty * 1.5), m.list) }
  myLoans(u: string) { return this.sql.all('SELECT * FROM loans WHERE lender=? OR borrower=? ORDER BY id DESC LIMIT 100', u, u).map((l) => ({ ...l, role: l.lender === u ? 'lender' : 'borrower' })) }
  offerLoan(u: string, b: Row) {
    this.open()
    const m = this.model(b.model), qty = this.qty(b.qty), days = int(b.days, 'days', 1, 180), bps = int(b.interestBps, 'interestBps', 0, 5000)
    this.fits(days * DAY)
    this.sql.all(`INSERT INTO loan_offers(lender,model,qty,days,bps,status,created) VALUES(?,?,?,?,?,'open',?)`, u, m.id, qty, days, bps, this.now())
    const id = this.lastId()
    this.led.move(this.acct(u), `lof:${id}`, m.id, qty, 'loan_offer', id, u)
    return { id }
  }
  cancelLoanOffer(u: string, id: number) {
    const o = this.row(`SELECT * FROM loan_offers WHERE id=? AND lender=? AND status='open'`, id, u)
    this.led.move(`lof:${id}`, this.acct(u), o.model, o.qty, 'loan_cancel', id, u)
    this.sql.all(`UPDATE loan_offers SET status='cancelled' WHERE id=?`, id)
    return { id }
  }
  borrow(u: string, offer: number) {
    this.open()
    const o = this.row(`SELECT * FROM loan_offers WHERE id=? AND status='open'`, offer), m = this.model(o.model)
    if (o.lender === u) fail('own_offer', 'You cannot borrow your own offer')
    this.fits(o.days * DAY)
    const t = this.now(), col = this.collateral(m, o.qty), interest = Math.ceil((o.qty * o.bps) / 10_000)
    this.sql.all(`INSERT INTO loans(offer,lender,borrower,model,qty,interest,collateral,starts,due,status) VALUES(?,?,?,?,?,?,?,?,?,'active')`, offer, o.lender, u, m.id, o.qty, interest, col, t, t + o.days * DAY)
    const id = this.lastId()
    this.led.move(this.acct(u), `loan:${id}`, USD, col, 'loan_collateral', id, u)
    this.led.move(`lof:${offer}`, this.acct(u), m.id, o.qty, 'loan_start', id, u)
    this.sql.all(`UPDATE loan_offers SET status='taken' WHERE id=?`, offer)
    return { id, due: t + o.days * DAY, collateral: col, repay: o.qty + interest }
  }
  repay(u: string, id: number) {
    const l = this.row(`SELECT * FROM loans WHERE id=? AND borrower=? AND status='active'`, id, u)
    if (l.due <= this.now()) fail('overdue', 'The loan is already overdue', 409)
    this.led.move(this.acct(u), this.acct(l.lender), l.model, l.qty + l.interest, 'loan_repay', id, l.lender)
    this.led.move(`loan:${id}`, this.acct(u), USD, l.collateral, 'loan_release', id, u)
    this.sql.all(`UPDATE loans SET status='repaid' WHERE id=?`, id)
    return { id }
  }
  private defaultLoan(id: number) {
    const l = this.row('SELECT * FROM loans WHERE id=?', id)
    this.led.move(`loan:${id}`, this.acct(l.lender), USD, l.collateral, 'loan_default', id, l.lender)
    this.sql.all(`UPDATE loans SET status='defaulted' WHERE id=?`, id)
  }

  // ---------- long / short ----------
  positions(u: string) {
    return this.sql.all(`SELECT * FROM positions WHERE user=? ORDER BY status='open' DESC, id DESC LIMIT 100`, u)
      .map((p) => { const mark = this.mark(this.model(p.model)); return { ...p, mark, pnl: p.status === 'open' ? this.pnl(p, mark) : p.pnl } })
  }
  private pnl(p: Row, exit: number) { const d = p.side === 'long' ? exit - p.entry : p.entry - exit; return d >= 0 ? valueDown(p.size, d) : -valueUp(p.size, -d) }
  positionQuote(b: Row) {
    if (!this.cfg.positions) fail('disabled', 'Long/short is off', 403)
    const m = this.model(b.model), size = this.qty(b.size), entry = this.mark(m)
    if (b.side !== 'long' && b.side !== 'short') fail('invalid', 'side must be long or short')
    const [lose, win] = b.side === 'long' ? [entry - m.floor, m.list - entry] : [m.list - entry, entry - m.floor]
    const notional = valueUp(size, m.list)
    return { model: m.id, side: b.side as string, size, entry, list: m.list, floor: m.floor, notional, collateral: Math.max(1, valueUp(size, lose)), maxGain: valueUp(size, win), fee: Math.ceil((notional * POS_FEE_BPS) / 10_000) }
  }
  openPosition(u: string, b: Row) {
    this.open()
    const q = this.positionQuote(b)
    if (b.maxCollateral !== undefined && q.collateral + q.fee > int(b.maxCollateral, 'maxCollateral', 1, 1e12)) fail('slippage', 'The price changed, get a new quote', 409)
    const open = this.sql.all(`SELECT user, model, size FROM positions WHERE status='open'`).map((p) => ({ user: p.user, n: valueUp(p.size, this.model(p.model).list) }))
    const sum = (x: typeof open) => x.reduce((s, p) => s + p.n, q.notional)
    if (sum(open.filter((p) => p.user === u)) > this.cfg.posMaxUser) fail('limit', 'This exceeds the position limit per user')
    if (sum(open) > this.cfg.posMaxTotal) fail('limit', 'The app has reached its total position limit')
    this.sql.all(`INSERT INTO positions(user,model,side,size,entry,collateral,fee,status,opened) VALUES(?,?,?,?,?,?,?,'open',?)`, u, q.model, q.side, q.size, q.entry, q.collateral, q.fee, this.now())
    const id = this.lastId()
    this.led.move(this.acct(u), 'sys:vault', USD, q.fee, 'position_fee', id)
    this.led.move(this.acct(u), `pos:${id}`, USD, q.collateral, 'position_open', id, u)
    this.led.move('sys:vault', `cov:${id}`, USD, q.maxGain, 'position_cover', id) // the maximum gain is reserved up front
    return { id, ...q }
  }
  private settlePosition(p: Row) {
    const exit = this.mark(this.model(p.model)), pnl = Math.max(-p.collateral, this.pnl(p, exit)), me = this.acct(p.user)
    if (pnl >= 0) { this.led.move(`cov:${p.id}`, me, USD, pnl, 'position_gain', p.id, p.user); this.led.move(`pos:${p.id}`, me, USD, p.collateral, 'position_close', p.id, p.user) }
    else { this.led.move(`pos:${p.id}`, 'sys:vault', USD, -pnl, 'position_loss', p.id); this.led.move(`pos:${p.id}`, me, USD, p.collateral + pnl, 'position_close', p.id, p.user) }
    this.led.move(`cov:${p.id}`, 'sys:vault', USD, this.led.bal(`cov:${p.id}`, USD), 'position_uncover', p.id)
    this.sql.all(`UPDATE positions SET status='closed', closed=?, exit=?, pnl=? WHERE id=?`, this.now(), exit, pnl, p.id)
    return { id: p.id, exit, pnl }
  }
  closePosition(u: string, id: number) {
    const p = this.row(`SELECT * FROM positions WHERE id=? AND user=? AND status='open'`, id, u)
    if (this.now() - p.opened < POS_MIN_AGE) fail('too_soon', 'Positions must stay open for at least 10 minutes', 409)
    return this.settlePosition(p)
  }

  // ---------- loop ----------
  loops(u: string) { return this.sql.all(`SELECT * FROM loops WHERE user=? AND status='active' ORDER BY id DESC`, u).map((l) => this.loopView(l)) }
  private loopView(l: Row) {
    const balances = Object.fromEntries(this.sql.all('SELECT asset, amount FROM balances WHERE acct=?', `loop:${l.id}`).map((r) => [r.asset, r.amount]))
    return { id: l.id, name: l.name, model: l.model, dailyUsd: l.daily, spentToday: l.day === this.day() ? l.spent : 0, keyHint: l.hint, address: l.address, balances }
  }
  private loop(u: string, id: number) { return this.row(`SELECT * FROM loops WHERE id=? AND user=? AND status='active'`, id, u) }
  createLoop(u: string, b: Row, keyHash: string, hint: string) {
    this.open()
    const name = text(b.name, 'name', 40), m = this.model(b.model), daily = int(b.dailyUsd, 'dailyUsd', 10_000, 1e10)
    if (this.sql.all(`SELECT COUNT(*) n FROM loops WHERE user=? AND status='active'`, u)[0].n >= 5) fail('too_many', 'You can have up to 5 Loops')
    this.sql.all(`INSERT INTO loops(user,name,model,daily,key_hash,hint,status,created) VALUES(?,?,?,?,?,?,'active',?)`, u, name, m.id, daily, keyHash, hint, this.now())
    return this.loopView(this.loop(u, this.lastId()))
  }
  setLoopAddress(id: number, address: string) { this.sql.all('UPDATE loops SET address=? WHERE id=? AND address IS NULL', address, id) }
  updateLoop(u: string, id: number, b: Row) {
    const l = this.loop(u, id)
    this.sql.all('UPDATE loops SET name=?, model=?, daily=? WHERE id=?', b.name === undefined ? l.name : text(b.name, 'name', 40),
      b.model === undefined ? l.model : this.model(b.model).id, b.dailyUsd === undefined ? l.daily : int(b.dailyUsd, 'dailyUsd', 10_000, 1e10), id)
    return this.loopView(this.loop(u, id))
  }
  rotateKey(u: string, id: number, keyHash: string, hint: string) { this.loop(u, id); this.sql.all('UPDATE loops SET key_hash=?, hint=? WHERE id=?', keyHash, hint, id); return { id } }
  fundLoop(u: string, id: number, amount: unknown) {
    this.open(); this.loop(u, id)
    this.led.move(this.acct(u), `loop:${id}`, USD, int(amount, 'amountUsd', 1, 1e12), 'loop_fund', id, u)
    return this.loopView(this.loop(u, id))
  }
  defundLoop(u: string, id: number, amount: unknown) {
    this.loop(u, id)
    this.led.move(`loop:${id}`, this.acct(u), USD, int(amount, 'amountUsd', 1, 1e12), 'loop_withdraw', id, u)
    return this.loopView(this.loop(u, id))
  }
  private drainLoop(l: Row) {
    for (const r of this.sql.all('SELECT asset, amount FROM balances WHERE acct=?', `loop:${l.id}`)) this.led.move(`loop:${l.id}`, this.acct(l.user), r.asset, r.amount, 'loop_drain', l.id, l.user)
  }
  /** The key is disabled and the balance returned; the address stays watched so late fees are not lost. */
  deleteLoop(u: string, id: number) {
    const l = this.loop(u, id); this.drainLoop(l)
    this.sql.all(`UPDATE loops SET status='deleted', key_hash=? WHERE id=?`, `deleted:${id}`, id)
    return { id }
  }

  // ---------- inference ----------
  private countRequest(u: string, tokens: number) {
    const d = this.day(), usr = this.row('SELECT day, requests FROM users WHERE id=?', u), n = usr.day === d ? usr.requests : 0
    if (n >= this.cfg.dailyRequests) fail('daily_limit', 'You have used all your requests for today', 429)
    if (this.usedToday() + tokens > this.cfg.globalDailyTokens) fail('app_limit', 'The app has used all its AI quota for today', 429)
    this.sql.all('UPDATE users SET day=?, requests=? WHERE id=?', d, n + 1, u)
  }
  private usedToday() { const [d, n] = (this.meta('tokens') ?? '|0').split('|'); return d === this.day() ? Number(n) : 0 }

  holdUser(u: string, model: string, est: number) {
    this.open()
    const m = this.model(model); this.countRequest(u, est)
    let need = est
    const parts: [number, number][] = []
    for (const r of this.activeRentals(u, m.id)) { const q = Math.min(need, this.led.bal(`rent:${r.id}`, m.id)); if (q > 0) { parts.push([r.id, q]); need -= q } }
    return this.hold(u, this.acct(u), m, need, parts)
  }
  holdLoop(keyHash: string, model: string | undefined, est: number) {
    this.open()
    const l = this.sql.all(`SELECT * FROM loops WHERE key_hash=? AND status='active'`, keyHash)[0] ?? fail('bad_key', 'Invalid API key', 401)
    const m = this.model(model || l.model), acct = `loop:${l.id}`; this.countRequest(l.user, est)
    const need = est - this.led.bal(acct, m.id)
    if (need > 0) { // not enough credits: buy automatically from the Loop USD balance, within the daily limit
      const p = this.plan(m, 'buy', l.user, m.list, need), spent = l.day === this.day() ? l.spent : 0
      if (spent + p.value > l.daily) fail('loop_limit', 'This Loop has reached its daily limit', 429)
      this.execute(m, 'buy', { acct, owner: l.user }, p, `loop:${l.id}`)
      this.sql.all('UPDATE loops SET day=?, spent=? WHERE id=?', this.day(), spent + p.value, l.id)
    }
    return { ...this.hold(l.user, acct, m, est, []), model: m.id }
  }
  private hold(u: string, home: string, m: Model, own: number, parts: [number, number][]) {
    this.sql.all('INSERT INTO holds(user,home,model,own,parts,expires) VALUES(?,?,?,?,?,?)', u, home, m.id, own, JSON.stringify(parts), this.now() + HOLD_TTL)
    const id = this.lastId()
    this.led.move(home, `hold:${id}`, m.id, own, 'infer_hold', id, u)
    for (const [r, q] of parts) this.led.move(`rent:${r}`, `hr:${id}:${r}`, m.id, q, 'infer_hold', id, this.row('SELECT owner FROM rentals WHERE id=?', r).owner)
    return { hold: id }
  }
  /** Burns the tokens used and returns the rest. used=0 means cancelled at no cost. */
  settle(id: number, used: number) {
    const h = this.sql.all('SELECT * FROM holds WHERE id=?', id)[0]
    if (!h) return { charged: 0, fromRentals: 0 }
    let left = Math.max(0, Math.ceil(used)), rented = 0
    for (const [r, q] of JSON.parse(h.parts) as [number, number][]) {
      const burn = Math.min(left, q), a = `hr:${id}:${r}`, ren = this.row('SELECT * FROM rentals WHERE id=?', r)
      this.led.move(a, 'sys:issuer', h.model, burn, 'infer', id); left -= burn; rented += burn
      if (ren.status === 'active') this.led.move(a, `rent:${r}`, h.model, q - burn, 'infer_release', id, ren.owner)
      else this.led.move(a, this.acct(ren.owner), h.model, q - burn, 'infer_release', id, ren.owner)
    }
    const burn = Math.min(left, h.own)
    this.led.move(`hold:${id}`, 'sys:issuer', h.model, burn, 'infer', id)
    // A Loop can be deleted mid-request: leftover credits go back to the user.
    const gone = h.home.startsWith('loop:') && this.row('SELECT status FROM loops WHERE id=?', Number(h.home.slice(5))).status !== 'active'
    this.led.move(`hold:${id}`, gone ? this.acct(h.user) : h.home, h.model, h.own - burn, 'infer_release', id, h.user)
    this.sql.all('DELETE FROM holds WHERE id=?', id)
    if (burn + rented) this.setMeta('tokens', `${this.day()}|${this.usedToday() + burn + rented}`)
    return { charged: burn + rented, fromRentals: rented }
  }

  // ---------- wallet, deposit, withdraw ----------
  nonce(u: string, nonce: string, message: string) {
    this.sql.all('DELETE FROM nonces WHERE user=? OR expires<?', u, this.now())
    this.sql.all('INSERT INTO nonces(nonce,user,message,expires) VALUES(?,?,?,?)', nonce, u, message, this.now() + 10 * MIN)
    return { nonce, message }
  }
  takeNonce(u: string, nonce: string): string {
    const n = this.sql.all('SELECT message FROM nonces WHERE nonce=? AND user=? AND expires>?', nonce, u, this.now())[0] ?? fail('bad_nonce', 'The request expired, try again')
    this.sql.all('DELETE FROM nonces WHERE nonce=?', nonce)
    return n.message
  }
  linkWallet(u: string, address: string) {
    const w = this.sql.all('SELECT user FROM wallets WHERE address=?', address)[0]
    if (w && w.user !== u) fail('taken', 'This wallet is linked to another account', 409)
    if (!w) this.sql.all('INSERT INTO wallets(address,user,created) VALUES(?,?,?)', address, u, this.now())
    return { address }
  }
  /** Records an onchain transfer exactly once. Unknown senders are stored as 'unmatched'. */
  recordTransfer(t: { tx: string; log: number; from: string; to: string; amount: number }, treasury: string) {
    const old = this.sql.all('SELECT target, amount FROM onchain WHERE tx=? AND log=?', t.tx, t.log)[0]
    if (old && old.target !== 'unmatched') return { target: old.target as string, credited: 0 }
    let target = 'unmatched'
    // Loop -> treasury sweeps (or the reverse) only move funds that are already recorded.
    if (t.from === treasury || this.sql.all('SELECT id FROM loops WHERE address=?', t.from)[0]) target = 'internal'
    else if (t.to === treasury) {
      const w = this.sql.all('SELECT user FROM wallets WHERE address=?', t.from)[0]
      if (w) target = `user:${w.user}`
    } else {
      const l = this.sql.all('SELECT id FROM loops WHERE address=?', t.to)[0]
      if (!l) return { target: 'ignored', credited: 0 }
      target = `loop:${l.id}`
    }
    if (!old) this.sql.all('INSERT INTO onchain(tx,log,sender,recipient,amount,target,ts) VALUES(?,?,?,?,?,?,?)', t.tx, t.log, t.from, t.to, t.amount, target, this.now())
    if (target === 'unmatched' || target === 'internal') return { target, credited: 0 }
    return this.credit(t.tx, t.log, target)
  }
  private credit(tx: string, log: number, target: string) {
    const o = this.row('SELECT * FROM onchain WHERE tx=? AND log=?', tx, log), ref = `${tx}:${log}`, id = target.slice(5)
    if (target === 'vault') this.led.move('sys:external', 'sys:vault', USD, o.amount, 'vault_fund', ref)
    else if (target.startsWith('user:')) { this.row('SELECT id FROM users WHERE id=?', id); this.led.move('sys:external', this.acct(id), USD, o.amount, 'deposit', ref, id) }
    else {
      const l = this.row('SELECT * FROM loops WHERE id=?', Number(id))
      this.led.move('sys:external', l.status === 'active' ? `loop:${l.id}` : this.acct(l.user), USD, o.amount, 'loop_fee', ref, l.user)
    }
    this.sql.all('UPDATE onchain SET target=? WHERE tx=? AND log=?', target, tx, log)
    return { target, credited: o.amount as number }
  }
  assignTransfer(tx: string, log: number, target: string) {
    this.row(`SELECT tx FROM onchain WHERE tx=? AND log=? AND target='unmatched'`, tx, log)
    if (target !== 'vault' && !/^user:[0-9a-f]+$/.test(target)) fail('invalid', 'target must be vault or user:<id>')
    return this.credit(tx, log, target)
  }
  withdraw(u: string, b: Row) {
    if (this.meta('paused') === '1') fail('paused', 'Withdrawals are paused for now', 503)
    const address = text(b.address, 'address', 42).toLowerCase(), amount = int(b.amountUsd, 'amountUsd', 10_000, 1e12)
    this.row('SELECT address FROM wallets WHERE address=? AND user=?', address, u)
    this.sql.all(`INSERT INTO withdrawals(user,address,amount,status,created) VALUES(?,?,?,'pending',?)`, u, address, amount, this.now())
    const id = this.lastId()
    this.led.move(this.acct(u), `wd:${id}`, USD, amount, 'withdraw_hold', id, u)
    return { id, status: 'pending' }
  }
  withdrawals(u: string) { return this.sql.all('SELECT id, address, amount, status, created, tx FROM withdrawals WHERE user=? ORDER BY id DESC LIMIT 50', u) }
  rejectWithdrawal(id: number) {
    const w = this.row(`SELECT * FROM withdrawals WHERE id=? AND status='pending'`, id)
    this.led.move(`wd:${id}`, this.acct(w.user), USD, w.amount, 'withdraw_reject', id, w.user)
    this.sql.all(`UPDATE withdrawals SET status='rejected' WHERE id=?`, id)
    return { id }
  }
  withdrawal(id: number) { return this.row('SELECT * FROM withdrawals WHERE id=?', id) }
  /** Called after a treasury -> user transfer is verified onchain. One transfer covers one withdrawal only. */
  payWithdrawal(id: number, t: { tx: string; log: number; from: string; to: string; amount: number }) {
    const w = this.row(`SELECT * FROM withdrawals WHERE id=? AND status='pending'`, id)
    if (w.address !== t.to || w.amount !== t.amount) fail('mismatch', 'The transfer does not match the withdrawal')
    if (this.sql.all('SELECT tx FROM onchain WHERE tx=? AND log=?', t.tx, t.log)[0]) fail('used', 'This transfer was already used', 409)
    this.sql.all('INSERT INTO onchain(tx,log,sender,recipient,amount,target,ts) VALUES(?,?,?,?,?,?,?)', t.tx, t.log, t.from, t.to, t.amount, `withdrawal:${id}`, this.now())
    this.led.move(`wd:${id}`, 'sys:external', USD, w.amount, 'withdraw', id)
    this.sql.all(`UPDATE withdrawals SET status='paid', tx=? WHERE id=?`, t.tx, id)
    return { id, status: 'paid' }
  }

  // ---------- operator ----------
  overview() {
    const sum = (q: string) => this.sql.all(q)[0].s ?? 0
    let floorLiability = 0
    for (const m of MODELS) floorLiability += valueUp(-this.led.bal('sys:issuer', m.id), m.floor)
    const reserve = this.led.bal('sys:reserve', USD), vault = this.led.bal('sys:vault', USD)
    const owed = sum(`SELECT SUM(amount) s FROM balances WHERE asset='USD' AND owner<>''`)
    const cover = sum(`SELECT SUM(amount) s FROM balances WHERE asset='USD' AND acct LIKE 'cov:%'`)
    return {
      users: sum('SELECT COUNT(*) s FROM users'), closed: this.closed(), paused: this.meta('paused') === '1',
      owedToUsers: owed, floorLiability, reserve, vault, cover,
      /** minimum USDG that must exist onchain */ required: owed + floorLiability + vault + cover,
      profit: reserve - floorLiability, faucetIssued: -this.led.bal('sys:faucet', USD),
      tokensToday: this.usedToday(), audit: this.led.audit(),
      withdrawals: this.sql.all(`SELECT * FROM withdrawals WHERE status='pending' ORDER BY id`),
      unmatched: this.sql.all(`SELECT * FROM onchain WHERE target='unmatched' ORDER BY ts`),
    }
  }
  coin(): string | undefined { return this.meta('coin') }
  /** Empty = no coin shown. */
  setCoin(address: string) { this.setMeta('coin', address); return { address } }
  links(): string | undefined { return this.meta('links') }
  setLinks(x: string, github: string) { this.setMeta('links', JSON.stringify({ x, github })); return { x, github } }
  pause(on: boolean) { this.setMeta('paused', on ? '1' : '0'); return { paused: on } }
  testVault(amount: unknown) {
    if (!this.cfg.faucet) fail('disabled', 'Testnet only', 403)
    this.led.move('sys:faucet', 'sys:vault', USD, int(amount, 'amountUsd', 1, 1e12), 'vault_test'); return { vault: this.led.bal('sys:vault', USD) }
  }
  loopAddresses() { return this.sql.all('SELECT id, address FROM loops WHERE address IS NOT NULL').map((r) => ({ id: r.id as number, address: r.address as string })) }
  /** Deletes all user data. Only after closing, once everyone has been paid. */
  purge(confirm: unknown) {
    if (!this.closed()) fail('open', 'The app has not closed yet', 409)
    if (confirm !== 'DELETE ALL DATA') fail('confirm', 'Send confirm: "DELETE ALL DATA"')
    const owed = this.sql.all(`SELECT COUNT(*) n FROM balances WHERE owner<>'' AND (asset<>'USD' OR amount>=10000)`)[0].n + this.sql.all(`SELECT COUNT(*) n FROM onchain WHERE target='unmatched'`)[0].n
    if (owed) fail('owed', 'Some user balances or transfers are still unsettled', 409)
    for (const t of ['users', 'wallets', 'nonces', 'balances', 'journal', 'orders', 'trades', 'marks', 'rent_offers', 'rentals', 'loan_offers', 'loans', 'positions', 'loops', 'holds', 'withdrawals', 'onchain', 'idem']) this.sql.all(`DELETE FROM ${t}`)
    this.setMeta('purged', String(this.now()))
    return { purged: true }
  }

  // ---------- schedule (every minute) ----------
  tick(): string[] {
    const t = this.now(), errors: string[] = []
    // Each item is its own transaction: one failure does not block the others.
    const each = (rows: Row[], fn: (r: Row) => void) => { for (const r of rows) try { this.sql.tx(() => fn(r)) } catch (e) { errors.push(String(e)) } }
    each(this.sql.all('SELECT id FROM holds WHERE expires<=?', t), (r) => this.settle(r.id, 0))
    each(this.sql.all(`SELECT id FROM rentals WHERE status='active' AND ends<=?`, t), (r) => this.endRental(r.id))
    each(this.sql.all(`SELECT id FROM loans WHERE status='active' AND due<=?`, t), (r) => this.defaultLoan(r.id))
    if (this.closed()) this.windDown(each)
    else this.sample()
    this.sql.all('DELETE FROM idem WHERE ts<?', t - DAY)
    this.sql.all('DELETE FROM marks WHERE ts<?', t - 14 * DAY)
    return errors
  }
  /** After the closing date: everything is cancelled, credits are bought back at the floor price, then withdrawals are created automatically. */
  private windDown(each: (rows: Row[], fn: (r: Row) => void) => void) {
    each(this.sql.all(`SELECT id FROM orders WHERE status='open'`), (r) => this.cancel(r.id))
    each(this.sql.all(`SELECT id, owner FROM rent_offers WHERE status='open'`), (r) => this.cancelRentOffer(r.owner, r.id))
    each(this.sql.all(`SELECT id, lender FROM loan_offers WHERE status='open'`), (r) => this.cancelLoanOffer(r.lender, r.id))
    each(this.sql.all(`SELECT * FROM positions WHERE status='open'`), (r) => this.settlePosition(r))
    each(this.sql.all(`SELECT * FROM loops WHERE status='active'`), (r) => this.drainLoop(r))
    each(this.sql.all(`SELECT acct, asset, amount, owner FROM balances WHERE acct LIKE 'u:%' AND asset<>'USD'`), (r) => {
      const m = this.model(r.asset)
      this.led.move(r.acct, 'sys:issuer', m.id, r.amount, 'close_redeem'); this.led.move('sys:reserve', r.acct, USD, valueDown(r.amount, m.floor), 'close_redeem', '', r.owner)
    })
    if (this.meta('paused') === '1') return
    each(this.sql.all(`SELECT b.owner u, b.amount a, (SELECT address FROM wallets w WHERE w.user=b.owner ORDER BY created DESC LIMIT 1) w FROM balances b WHERE b.acct LIKE 'u:%' AND b.asset='USD' AND b.amount>=10000`),
      (r) => { if (r.w) this.withdraw(r.u, { address: r.w, amountUsd: r.a }) })
  }
}
