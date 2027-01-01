// Operator panel. The token is read from a local file and never printed.
// node scripts/admin.mjs <local|testnet|mainnet> <url> <command> [args...]
import { readFileSync } from 'node:fs'
const call = async (m, p, b) => { const r = await fetch(new URL('/api/admin' + p, url), { method: m, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { ok: r.ok, j: await r.json() } }
const [env, url, cmd, ...a] = process.argv.slice(2)
const C = {
  status: ['GET', '/overview'], pause: ['POST', '/pause', { on: true }], resume: ['POST', '/pause', { on: false }],
  paid: ['POST', `/withdrawals/${a[0]}/paid`, { txHash: a[1] }], reject: ['POST', `/withdrawals/${a[0]}/reject`, {}],
  assign: ['POST', '/deposits/assign', { tx: a[0], log: Number(a[1]), target: a[2] }], 'vault-test': ['POST', '/vault/test', { amountUsd: Math.round(Number(a[0]) * 1e6) }],
  'pay-test': ['PAY'],
  purge: ['POST', '/purge', { confirm: a.join(' ') }],
}[cmd]
if (!C || !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url ?? '')) { console.error('commands: status | pause | resume | paid <id> <txHash> | pay-test <id> (local) | reject <id> | assign <tx> <log> <vault|user:id> | vault-test <usd> | purge DELETE ALL DATA'); process.exit(1) }
const token = /ADMIN_TOKEN='([^']+)'/.exec(readFileSync(env === 'local' ? '.dev.vars' : `secrets/${env}.txt`, 'utf8'))?.[1]
if (cmd === 'pay-test') { // local only: the simulated treasury pays, then the server verifies it as on mainnet
  if (env !== 'local') { console.error('pay-test is local only'); process.exit(1) }
  const w = (await call('GET', '/overview')).j.withdrawals?.find((x) => x.id === Number(a[0]))
  if (!w) { console.error('That withdrawal does not exist or is already settled'); process.exit(1) }
  const p = await (await fetch('http://127.0.0.1:8546', { method: 'POST', body: JSON.stringify({ id: 1, method: 'dev_pay', params: [w.address, w.amount] }) })).json()
  if (p.error) { console.error(p.error.message); process.exit(1) }
  await new Promise((f) => setTimeout(f, 3_200)); C.splice(0, 3, 'POST', `/withdrawals/${w.id}/paid`, { txHash: p.result })
}
const r = await call(...C)
console.log(JSON.stringify(r.j, null, 2)); if (!r.ok) process.exitCode = 1
