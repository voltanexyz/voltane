import assert from 'node:assert/strict'
import test from 'node:test'
import { MODELS } from '../src/models.ts'
import { code, DAY, DS, GLM, HOUR, MIN, setup } from './helpers.ts'
const eq: typeof assert.equal = assert.equal
const healthy = (e: any) => assert.deepEqual(e.led.audit(), [])
const buy = (e: any, u: string, qty: number, model = DS) => e.placeOrder(u, { model, side: 'buy', type: 'market', qty })

test('floor price always exceeds worst-case AI cost (all output tokens, 17,000 IDR per USD)', () => {
  for (const m of MODELS) assert.ok(m.floor > (Math.max(m.costIn, m.costOut) / 17_000) * 1e6, m.id)
})
test('buy from the app at the issue price, sell back at 80%', () => {
  const { e, user } = setup(), a = user('a')
  buy(e, a, 1_000_000); eq(e.led.bal(`u:${a}`, 'USD'), 50e6 - 600_000)
  e.placeOrder(a, { model: DS, side: 'sell', type: 'market', qty: 1_000_000 }); eq(e.led.bal(`u:${a}`, 'USD'), 50e6 - 120_000); healthy(e)
})
test('order book: price priority, maker price, remainder, and cancel', () => {
  const { e, user } = setup(), [a, b, c] = ['a', 'b', 'c'].map((n) => user(n))
  buy(e, a, 3_000_000); buy(e, b, 3_000_000)
  e.placeOrder(a, { model: DS, side: 'sell', type: 'limit', price: 560_000, qty: 1_000_000 })
  e.placeOrder(b, { model: DS, side: 'sell', type: 'limit', price: 550_000, qty: 1_000_000 })
  const q = e.orderQuote(c, { model: DS, side: 'buy', type: 'market', qty: 2_500_000 })
  const r = buy(e, c, 2_500_000)
  eq(r.value, 550_000 + 560_000 + 300_000); eq(q.value, r.value); eq(q.fromBook, 2_000_000)
  const o = e.placeOrder(c, { model: DS, side: 'buy', type: 'limit', price: 500_000, qty: 1_000_000 }); eq(o.resting, 1_000_000); eq(e.me(c).balances.USD.locked, 500_000)
  assert.throws(() => e.cancelOrder(a, o.id), code('not_found')); e.cancelOrder(c, o.id); eq(e.me(c).balances.USD.locked, 0); healthy(e)
})
test('self-trading is impossible', () => {
  const { e, user } = setup(), a = user('a'); buy(e, a, 1_000_000)
  e.placeOrder(a, { model: DS, side: 'sell', type: 'limit', price: 500_000, qty: 1_000_000 })
  eq(e.placeOrder(a, { model: DS, side: 'buy', type: 'limit', price: 500_000, qty: 1_000_000 }).filled, 0)
  eq(e.orders(a).filter((o: any) => o.status === 'open').length, 1); healthy(e)
})
test('insufficient balance: the whole action rolls back', () => {
  const { e, user, run } = setup(), a = user('a')
  assert.throws(() => run(() => buy(e, a, 1_000_000_000)), code('insufficient_usd'))
  eq(e.led.bal(`u:${a}`, 'USD'), 50e6); eq(e.orders(a).length, 0); healthy(e)
})
test('malformed input rejected', () => {
  const { e, user, run } = setup(), a = user('a')
  for (const qty of [-1, 0, 1.5, NaN, Infinity, '1000000', 1e18, null]) assert.throws(() => run(() => buy(e, a, qty as any)), code('invalid'))
  assert.throws(() => run(() => e.placeOrder(a, { model: DS, side: 'buy', type: 'limit', price: 700_000, qty: 1e6 })), code('invalid'))
  assert.throws(() => run(() => e.fundLoop(a, 1, -5)), code('not_found'))
})
test('idempotency key: a double click runs once', () => {
  const { e, user } = setup(), a = user('a')
  const one = e.run('k', () => buy(e, a, 1_000_000)), two = e.run('k', () => buy(e, a, 1_000_000))
  assert.deepEqual(one, two); eq(e.led.bal(`u:${a}`, DS), 1_000_000)
})
test('atomic swap with a slippage limit', () => {
  const { e, user, run } = setup(), a = user('a'); buy(e, a, 1_000_000)
  const q = e.swapQuote(a, { from: DS, to: GLM, qty: 1_000_000 }); eq(q.out, 960_000)
  assert.throws(() => run(() => e.swap(a, { from: DS, to: GLM, qty: 1_000_000, minOut: q.out + 1 })), code('slippage'))
  eq(e.swap(a, { from: DS, to: GLM, qty: 1_000_000, minOut: q.out }).out, q.out); eq(e.led.bal(`u:${a}`, DS), 0); healthy(e)
})
test('rentals: rented tokens are used first, the rest returns to the owner', () => {
  const { e, clock, user } = setup(), [a, b] = [user('a'), user('b')]; buy(e, a, 1_000_000)
  const o = e.offerRent(a, { model: DS, qty: 1_000_000, hours: 2, priceUsd: 100_000 })
  assert.throws(() => e.rent(a, o.id), code('own_offer')); e.rent(b, o.id)
  const h = e.holdUser(b, DS, 5_000); assert.deepEqual(e.settle(h.hold, 3_000), { charged: 3_000, fromRentals: 3_000 })
  const late = e.holdUser(b, DS, 5_000); clock.t += 2 * HOUR; e.tick() // the rental ends while a request is still running
  eq(e.led.bal(`u:${a}`, DS), 997_000); eq(e.settle(late.hold, 9_999).charged, 0)
  assert.throws(() => e.holdUser(b, DS, 1_000), code('insufficient_credits')); healthy(e)
})
test('loans: 150% collateral, repayment with interest, and default', () => {
  const { e, clock, user } = setup(), [a, b] = [user('a'), user('b')]; buy(e, a, 2_000_000); buy(e, b, 100_000)
  const o1 = e.offerLoan(a, { model: DS, qty: 1_000_000, days: 1, interestBps: 1000 }), l1 = e.borrow(b, o1.id)
  eq(l1.collateral, 900_000); assert.throws(() => e.repay(a, l1.id), code('not_found')); e.repay(b, l1.id); eq(e.led.bal(`u:${a}`, DS), 2_100_000)
  const o2 = e.offerLoan(a, { model: DS, qty: 1_000_000, days: 1, interestBps: 0 }), l2 = e.borrow(b, o2.id), before = e.led.bal(`u:${a}`, 'USD')
  clock.t += DAY; assert.throws(() => e.repay(b, l2.id), code('overdue')); e.tick()
  eq(e.led.bal(`u:${a}`, 'USD'), before + 900_000); eq(e.led.bal(`u:${b}`, DS), 1_000_000); healthy(e)
})
test('long/short: max loss = collateral, the vault always covers it', () => {
  const { e, clock, user, run } = setup(), [a, b] = [user('a'), user('b')]
  assert.throws(() => run(() => e.openPosition(a, { model: DS, side: 'long', size: 10_000_000 })), code('vault_full'))
  e.testVault(10e6); e.tick()
  const p = e.openPosition(a, { model: DS, side: 'long', size: 10_000_000 }), s = e.openPosition(b, { model: DS, side: 'short', size: 10_000_000 })
  eq(p.collateral, 600_000); eq(p.maxGain, 600_000); assert.throws(() => e.closePosition(a, p.id), code('too_soon'))
  e.placeOrder(b, { model: DS, side: 'buy', type: 'limit', price: 600_000 - 1, qty: 1_000 }) // try to push the price
  clock.t += MIN; e.tick(); clock.t += 10 * MIN
  const moved = e.mark(MODELS[0]); assert.ok(moved < 565_000, `the average price must not jump: ${moved}`)
  const r = e.closePosition(a, p.id); assert.ok(r.pnl > 0 && r.pnl < 600_000); eq(e.closePosition(b, s.id).pnl, -r.pnl); eq(e.led.bal(`cov:${p.id}`, 'USD'), 0); healthy(e)
})
test('long/short: user limit and feature switch', () => {
  const { e, user, run } = setup({ posMaxUser: 1e6 }), a = user('a'); e.testVault(10e6)
  assert.throws(() => run(() => e.openPosition(a, { model: DS, side: 'long', size: 2_000_000 })), code('limit'))
  const off = setup({ positions: false }); assert.throws(() => off.e.openPosition(off.user('a'), { model: DS, side: 'long', size: 1_000 }), code('disabled'))
})
test('Loop: auto-buy credits, daily limit, key rotation, delete', () => {
  const { e, clock, user, run } = setup(), a = user('a')
  const l = e.createLoop(a, { name: 'agent', model: DS, dailyUsd: 10_000 }, 'h1', 'abcd'); e.fundLoop(a, l.id, 1_000_000)
  const h = e.holdLoop('h1', undefined, 10_000); eq(e.settle(h.hold, 4_000).charged, 4_000); eq(e.led.bal(`loop:${l.id}`, DS), 6_000)
  assert.throws(() => run(() => e.holdLoop('h1', undefined, 20_000)), code('loop_limit')); clock.t += DAY; e.settle(e.holdLoop('h1', undefined, 20_000).hold, 0)
  e.rotateKey(a, l.id, 'h2', 'x'); assert.throws(() => e.holdLoop('h1', undefined, 1_000), code('bad_key'))
  const run2 = e.holdLoop('h2', undefined, 1_000); e.deleteLoop(a, l.id); e.settle(run2.hold, 0)
  eq(e.led.bal(`loop:${l.id}`, 'USD'), 0); eq(e.led.bal(`loop:${l.id}`, DS), 0); assert.throws(() => e.holdLoop('h2', undefined, 1_000), code('bad_key')); healthy(e)
})
test('other users\' things cannot be touched', () => {
  const { e, user } = setup(), [a, b] = [user('a'), user('b')]; buy(e, a, 5_000_000); e.linkWallet(a, '0xa')
  const l = e.createLoop(a, { name: 'x', model: DS, dailyUsd: 1e6 }, 'h', 'x'), ro = e.offerRent(a, { model: DS, qty: 1_000, hours: 1, priceUsd: 1 }), lo = e.offerLoan(a, { model: DS, qty: 1_000, days: 1, interestBps: 0 })
  for (const f of [() => e.defundLoop(b, l.id, 1), () => e.deleteLoop(b, l.id), () => e.rotateKey(b, l.id, 'z', 'z'), () => e.cancelRentOffer(b, ro.id), () => e.cancelLoanOffer(b, lo.id), () => e.withdraw(b, { address: '0xa', amountUsd: 10_000 })]) assert.throws(f, code('not_found'))
  assert.throws(() => e.linkWallet(b, '0xa'), code('taken'))
})
test('user request limit, app AI quota, and user quota', () => {
  const { e, user } = setup({ dailyRequests: 2, globalDailyTokens: 5_000, maxUsers: 2 }), a = user('a'); buy(e, a, 1_000_000)
  e.settle(e.holdUser(a, DS, 2_000).hold, 2_000); assert.throws(() => e.holdUser(a, DS, 4_000), code('app_limit'))
  e.settle(e.holdUser(a, DS, 1_000).hold, 0); assert.throws(() => e.holdUser(a, DS, 1_000), code('daily_limit')); user('b'); assert.throws(() => e.user('c'), code('full'))
})
test('deposit: credited once, unknown senders held, internal sweeps ignored', () => {
  const { e, user } = setup(), a = user('a', false), T = '0xt'; e.linkWallet(a, '0xa')
  const tr = (tx: string, from: string, to = T) => ({ tx, log: 0, from, to, amount: 1_000_000 })
  eq(e.recordTransfer(tr('1', '0xa'), T).credited, 1_000_000); eq(e.recordTransfer(tr('1', '0xa'), T).credited, 0); eq(e.led.bal(`u:${a}`, 'USD'), 1_000_000)
  eq(e.recordTransfer(tr('2', '0xz'), T).target, 'unmatched'); e.linkWallet(a, '0xz'); eq(e.recordTransfer(tr('2', '0xz'), T).credited, 1_000_000)
  const l = e.createLoop(a, { name: 'x', model: DS, dailyUsd: 1e6 }, 'h', 'x'); e.setLoopAddress(l.id, '0xl')
  e.recordTransfer(tr('3', '0xdex', '0xl'), T); eq(e.led.bal(`loop:${l.id}`, 'USD'), 1_000_000); eq(e.recordTransfer(tr('4', '0xl'), T).target, 'internal')
  e.recordTransfer(tr('5', '0xop'), T); e.assignTransfer('5', 0, 'vault'); eq(e.led.bal('sys:vault', 'USD'), 1_000_000); assert.throws(() => e.assignTransfer('5', 0, 'vault'), code('not_found')); healthy(e)
})
test('withdraw: held, rejected, and one transfer cannot settle two withdrawals', () => {
  const { e, user, run } = setup(), a = user('a'); e.linkWallet(a, '0xa')
  const w1 = e.withdraw(a, { address: '0xA', amountUsd: 1e6 }), w2 = e.withdraw(a, { address: '0xa', amountUsd: 1e6 }); eq(e.me(a).balances.USD.available, 48e6)
  const t = { tx: '9', log: 1, from: '0xt', to: '0xa', amount: 1e6 }; e.payWithdrawal(w1.id, t)
  assert.throws(() => run(() => e.payWithdrawal(w2.id, t)), code('used')); assert.throws(() => run(() => e.payWithdrawal(w1.id, { ...t, tx: '10' })), code('not_found'))
  assert.throws(() => run(() => e.payWithdrawal(w2.id, { ...t, tx: '11', amount: 5 })), code('mismatch')); e.rejectWithdrawal(w2.id); eq(e.me(a).balances.USD.available, 49e6); healthy(e)
})
test('closing: everything is returned, new actions rejected, data can only be purged once settled', () => {
  const s = setup(); const closeAt = s.clock.t + 7 * DAY; s.e.cfg.closeAt = closeAt
  const { e, clock, user, run } = s, [a, b] = [user('a'), user('b')]; e.testVault(5e6); buy(e, a, 5_000_000); e.linkWallet(a, '0xa'); e.linkWallet(b, '0xb')
  assert.throws(() => run(() => e.offerLoan(a, { model: DS, qty: 1_000, days: 8, interestBps: 0 })), code('past_close'))
  e.placeOrder(a, { model: DS, side: 'sell', type: 'limit', price: 590_000, qty: 1_000_000 }); e.offerRent(a, { model: DS, qty: 1_000_000, hours: 5, priceUsd: 5 }); e.offerLoan(a, { model: DS, qty: 1_000_000, days: 2, interestBps: 5 })
  const l = e.createLoop(b, { name: 'x', model: DS, dailyUsd: 1e6 }, 'h', 'x'); e.fundLoop(b, l.id, 5e6); e.openPosition(b, { model: DS, side: 'long', size: 1_000_000 })
  assert.throws(() => e.purge('DELETE ALL DATA'), code('open')); clock.t = closeAt; assert.deepEqual(e.tick(), [])
  assert.throws(() => buy(e, a, 1_000), code('closed')); assert.throws(() => e.holdLoop('h', undefined, 1_000), code('closed'))
  const ov = e.overview(); eq(ov.withdrawals.length, 2); eq(ov.withdrawals.find((w: any) => w.user === a)!.amount, 50e6 - 3e6 + 2.4e6)
  assert.throws(() => e.purge('DELETE ALL DATA'), code('owed')); healthy(e)
  ov.withdrawals.forEach((w: any, i: number) => e.payWithdrawal(w.id, { tx: `p${i}`, log: 0, from: '0xt', to: w.address, amount: w.amount })); e.purge('DELETE ALL DATA'); eq(e.overview().users, 0)
})
test('random: 12,000 actions, balances always reconcile and reserves always cover', () => {
  let seed = 7; const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n } // mulberry32
  const { e, clock, user } = setup({ dailyRequests: 1e9 }), us = [...'abcdef'].map((n) => user(n)), holds: number[] = []; e.testVault(30e6)
  us.forEach((u, i) => { const l = e.createLoop(u, { name: 'l', model: GLM, dailyUsd: 1e9 }, `h${i}`, 'x'); e.fundLoop(u, l.id, 5e6); e.linkWallet(u, `0x${i}`) })
  const done: number[] = []
  for (let i = 0; i < 12_000; i++) {
    const n = rnd(6), u = us[n], m = MODELS[rnd(3)], qty = 1_000 + rnd(3_000_000), pick = (r: any[]) => r[rnd(r.length || 1)]?.id ?? 0
    const acts = [
      () => e.placeOrder(u, { model: m.id, side: rnd(2) ? 'buy' : 'sell', type: 'limit', price: m.floor + rnd(m.list - m.floor + 1), qty }),
      () => e.placeOrder(u, { model: m.id, side: rnd(2) ? 'buy' : 'sell', type: 'market', qty }), () => e.cancelOrder(u, pick(e.orders(u))),
      () => e.swap(u, { from: m.id, to: MODELS[rnd(3)].id, qty, minOut: 1 }), () => e.offerRent(u, { model: m.id, qty, hours: 1 + rnd(30), priceUsd: 1 + rnd(99_999) }), () => e.rent(u, pick(e.rentOffers())),
      () => e.offerLoan(u, { model: m.id, qty, days: 1 + rnd(3), interestBps: rnd(900) }), () => e.borrow(u, pick(e.loanOffers())), () => e.repay(u, pick(e.myLoans(u))),
      () => e.openPosition(u, { model: m.id, side: rnd(2) ? 'long' : 'short', size: qty }), () => e.closePosition(u, pick(e.positions(u))),
      () => holds.push(e.holdUser(u, m.id, 1_000 + rnd(9_000)).hold), () => holds.push(e.holdLoop(`h${n}`, m.id, 1_000 + rnd(9_000)).hold), () => e.settle(holds.splice(rnd(holds.length || 1), 1)[0] ?? 0, rnd(12_000)),
      () => e.faucet(u), () => e.withdraw(u, { address: `0x${n}`, amountUsd: 10_000 + rnd(500_000) }), () => { clock.t += rnd(3 * HOUR); assert.deepEqual(e.tick(), []) },
    ]
    const k = rnd(acts.length)
    try { e.run(undefined, acts[k] as any); done[k] = (done[k] ?? 0) + 1 } catch (x: any) { if (!x.code || x.code === 'ERR_ASSERTION') throw x }
    if (i % 250 === 0) { healthy(e); assert.ok(e.overview().profit >= 0, 'reserves too low') }
  }
  for (let k = 0; k < 17; k++) assert.ok((done[k] ?? 0) >= 10, `action #${k} only succeeded ${done[k] ?? 0} times`); healthy(e); assert.ok(e.overview().profit >= 0)
  e.cfg.closeAt = clock.t + 5 * DAY; clock.t = e.cfg.closeAt; assert.deepEqual(e.tick(), []); assert.deepEqual(e.tick(), []); healthy(e)
  eq(e.led.sql.all(`SELECT COUNT(*) n FROM balances WHERE owner<>'' AND acct NOT LIKE 'wd:%' AND (asset<>'USD' OR amount>=10000)`)[0].n, 0, 'all user funds are queued for withdrawal')
})
