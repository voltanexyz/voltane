import { DurableObject } from 'cloudflare:workers'
import { verifyMessage } from 'viem'
import { chainReady, loopAddress, scan, SCAN_STEP } from './chain.ts'
import { engineConfig, missing, publicCoin, publicSocial, type Env } from './config.ts'
import { Engine } from './engine.ts'
import type { Sql } from './ledger.ts'
import { AppError } from './util.ts'

export type Result = { ok: true; data: any } | { ok: false; code: string; message: string; status: number }

/** Actions the Worker may call. `m` = changes the market, so it is broadcast over WebSocket. */
const OPS = {
  user: '', me: '', faucet: '', activity: '', markets: '', market: '', history: '',
  orderQuote: '', placeOrder: 'm', cancelOrder: 'm', orders: '', swapQuote: '', swap: 'm',
  rentOffers: '', myRentals: '', offerRent: '', cancelRentOffer: '', rent: '',
  loanOffers: '', myLoans: '', offerLoan: '', cancelLoanOffer: '', borrow: '', repay: '',
  positions: '', positionQuote: '', openPosition: '', closePosition: '',
  loops: '', createLoop: '', updateLoop: '', rotateKey: '', fundLoop: '', defundLoop: '', deleteLoop: '',
  holdUser: '', holdLoop: '', settle: '', nonce: '', takeNonce: '', linkWallet: '', recordTransfer: '', assignTransfer: '',
  withdraw: '', withdrawals: '', rejectWithdrawal: '', withdrawal: '', payWithdrawal: '', overview: '', pause: '', testVault: '', loopAddresses: '', purge: '', coin: '', setCoin: 'm', links: '', setLinks: 'm',
} as const
export type Op = keyof typeof OPS

export class EngineDO extends DurableObject<Env> {
  eng: Engine
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const sql: Sql = { all: (q, ...p) => ctx.storage.sql.exec(q, ...p).toArray(), tx: (fn) => ctx.storage.transactionSync(fn) }
    this.eng = new Engine(sql, engineConfig(env))
    ctx.blockConcurrencyWhile(async () => { if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + 1_000) })
  }
  async call(op: Op, args: unknown[], idem?: string): Promise<Result> {
    try {
      if (!Object.hasOwn(OPS, op)) throw new Error('unknown op')
      const data = this.eng.run(idem, () => {
        const r = (this.eng as any)[op](...args)
        if (op === 'createLoop' && this.env.LOOP_XPUB) { r.address = loopAddress(this.env.LOOP_XPUB, r.id); this.eng.setLoopAddress(r.id, r.address) }
        return r
      })
      if (OPS[op] === 'm') this.broadcast()
      return { ok: true, data }
    } catch (e) {
      if (e instanceof AppError) return { ok: false, code: e.code, message: e.message, status: e.status }
      console.error('engine', op, e)
      return { ok: false, code: 'internal', message: 'Something went wrong on the server', status: 500 }
    }
  }
  /** Lives here because the free Worker CPU limit (10 ms) is too tight for it. */
  async verify(address: string, message: string, signature: string): Promise<boolean> {
    return verifyMessage({ address: address as `0x${string}`, message, signature: signature as `0x${string}` }).catch(() => false)
  }
  private news() { return JSON.stringify({ type: 'markets', data: this.eng.markets(), coin: publicCoin(this.env, this.eng.coin()), social: publicSocial(this.env, this.eng.links()) }) }
  private broadcast() {
    const s = this.ctx.getWebSockets()
    if (!s.length) return
    const msg = this.news()
    for (const w of s) try { w.send(msg) } catch { /* already disconnected */ }
  }
  async fetch(): Promise<Response> {
    if (this.ctx.getWebSockets().length >= 200) return Response.json({ error: 'Too many connections', code: 'busy' }, { status: 503 })
    const pair = new WebSocketPair()
    this.ctx.acceptWebSocket(pair[1])
    pair[1].send(this.news())
    return new Response(null, { status: 101, webSocket: pair[0] })
  }
  async webSocketMessage() { /* one way: server -> client */ }
  async webSocketClose(ws: WebSocket) { try { ws.close() } catch { /* already closed */ } }

  async alarm() {
    try {
      for (const e of this.eng.tick()) console.error('tick', e)
      if (chainReady(this.env) && !missing(this.env).length) await this.scanChain()
      this.broadcast()
    } catch (e) { console.error('alarm', e) } finally { await this.ctx.storage.setAlarm(Date.now() + 60_000) }
  }
  private async scanChain() {
    const treasury = this.env.TREASURY!.toLowerCase()
    const watch = [treasury, ...this.eng.loopAddresses().map((l) => l.address)]
    const key = `scan:${this.env.CHAIN_ID}` // block numbers of one network mean nothing on another
    for (let i = 0; i < 4; i++) { // catch up in steps
      const last = this.eng.meta(key), from = last === undefined ? undefined : Number(last)
      const r = await scan(this.env, from, watch)
      this.ctx.storage.transactionSync(() => { for (const t of r.found) this.eng.recordTransfer(t, treasury); this.eng.setMeta(key, String(r.next)) })
      if (from === undefined || r.next - from < SCAN_STEP) return
    }
  }
}
