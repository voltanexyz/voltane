// Simulated blockchain for local use. Signatures are really verified, the money is not real.
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { keccak256, parseTransaction, recoverTransactionAddress } from 'viem'
export const CHAIN = 31337, PORT = 8546, TOKEN = '0x00000000000000000000000000000000000fa4e5', TREASURY = '0x000000000000000000000000000000000000dea1'
const COIN = '0x000000000000000000000000000000000000c011'
const TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', FILE = '.wrangler/fake-chain.json'
const hex = (n) => '0x' + BigInt(n).toString(16), pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0'), low = (a) => String(a).toLowerCase()
// One block per second, tied to the clock, so block numbers keep advancing while it is off.
const head = () => Math.floor(Date.now() / 1000) - 1_790_000_000
export function startChain() {
  const s = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { usdg: {}, eth: {}, nonce: {}, txs: [] }
  const save = () => { mkdirSync('.wrangler', { recursive: true }); writeFileSync(FILE, JSON.stringify(s)) }
  const transfer = (from, to, amount, tx) => {
    const ok = (s.usdg[from] ?? 0) >= amount
    if (ok) { s.usdg[from] = (s.usdg[from] ?? 0) - amount; s.usdg[to] = (s.usdg[to] ?? 0) + amount }
    s.txs.push({ tx, block: head(), ok, from, to, amount }); save(); return tx
  }
  const log = (t) => ({ address: TOKEN, topics: [TOPIC, pad(t.from), pad(t.to)], data: hex(t.amount), transactionHash: t.tx, logIndex: '0x0', blockNumber: hex(t.block), removed: false })
  const M = {
    eth_chainId: () => hex(CHAIN), eth_blockNumber: () => hex(head()),
    eth_getTransactionCount: ([a]) => hex(s.nonce[low(a)] ?? 0), eth_getBalance: ([a]) => hex(s.eth[low(a)] ?? 0),
    // One fake coin for testing /admin locally: 0x00…c011, ticker TEST.
    eth_getCode: ([a]) => low(a) === COIN ? '0x01' : '0x',
    eth_call: ([c]) => low(c.to) === COIN ? '0x' + (32).toString(16).padStart(64, '0') + (4).toString(16).padStart(64, '0') + Buffer.from('TEST').toString('hex').padEnd(64, '0') : hex(s.usdg['0x' + low(c.data).slice(-40)] ?? 0),
    eth_getTransactionReceipt: ([h]) => { const t = s.txs.find((x) => x.tx === low(h)); return t ? { status: t.ok ? '0x1' : '0x0', blockNumber: hex(t.block), logs: t.ok ? [log(t)] : [] } : null },
    eth_getLogs: ([f]) => s.txs.filter((t) => t.ok && t.block >= Number(f.fromBlock) && t.block <= Number(f.toBlock) && (!f.topics?.[2] || f.topics[2].includes(pad(t.to)))).map(log),
    async eth_sendRawTransaction([raw]) {
      const t = parseTransaction(raw), from = low(await recoverTransactionAddress({ serializedTransaction: raw })), d = low(t.data ?? '')
      if (t.chainId !== CHAIN) throw new Error('wrong network')
      if ((t.nonce ?? 0) !== (s.nonce[from] ?? 0)) throw new Error('wrong nonce')
      if (BigInt(s.eth[from] ?? 0) < 10n ** 14n) throw new Error('not enough ETH for gas')
      if (low(t.to) !== TOKEN || !/^0xa9059cbb[0-9a-f]{128}$/.test(d)) throw new Error('only simulated USDG transfers')
      s.nonce[from] = (s.nonce[from] ?? 0) + 1; s.eth[from] = String(BigInt(s.eth[from]) - 10n ** 13n)
      return transfer(from, '0x' + d.slice(34, 74), Number(BigInt('0x' + d.slice(74))), keccak256(raw))
    },
    dev_fund: ([a]) => { if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error('invalid address'); s.usdg[low(a)] = 20_000_000; s.eth[low(a)] = String(10n ** 16n); save(); return true },
    dev_pay: ([to, amount]) => transfer(TREASURY, low(to), Number(amount), '0x' + randomBytes(32).toString('hex')),
  }
  const srv = createServer(async (req, res) => {
    let id = 1, out
    try { let b = ''; for await (const c of req) b += c; const j = JSON.parse(b); id = j.id; if (!Object.hasOwn(M, j.method)) throw new Error('unknown method'); out = { result: await M[j.method](j.params ?? []) } } catch (e) { out = { error: { code: -32000, message: e.message } } }
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id, ...out }))
  })
  srv.on('error', (e) => console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use; using the simulated chain that is already running.` : e))
  srv.listen(PORT, '127.0.0.1', () => console.log(`Simulated chain ready on port ${PORT}`))
}
