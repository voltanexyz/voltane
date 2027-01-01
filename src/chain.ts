import { HDKey } from '@scure/bip32'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { publicKeyToAddress } from 'viem/accounts'
import type { Env } from './config.ts'
import { AppError, fail, hex } from './util.ts'

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
export interface Transfer { tx: string; log: number; from: string; to: string; amount: number }
export const chainReady = (e: Env) => !!(e.RPC_URL && e.TOKEN_ADDRESS && e.TREASURY)
const pad = (a: string) => '0x' + a.slice(2).toLowerCase().padStart(64, '0')
const unpad = (t: string) => '0x' + t.slice(26).toLowerCase()

const verified = new Set<string>()
async function ask(e: Env, url: string, method: string, params: unknown[]): Promise<any> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(5_000) })
  return r.json()
}
/** Every RPC, backup included, must prove it is on the right network before its answers are trusted. */
async function verify(e: Env, url: string) {
  const k = `${url} ${e.CHAIN_ID}`
  if (!e.CHAIN_ID || verified.has(k)) return
  const j = await ask(e, url, 'eth_chainId', [])
  if (typeof j?.result !== 'string') throw new Error(`rejected ${j?.error?.code}`)
  if (Number(j.result) !== Number(e.CHAIN_ID)) throw new AppError('wrong_chain', 'The RPC points to the wrong network', 503)
  verified.add(k)
}
/** Reads are retried with backoff, alternating with the backup RPC. Sending a transaction is never retried. */
export async function rpc<T = any>(e: Env, method: string, params: unknown[]): Promise<T> {
  const read = /^eth_(get|call|chainId|blockNumber)/.test(method), urls = [e.RPC_URL!, ...(read && e.RPC_BACKUP ? [e.RPC_BACKUP] : [])]
  let last = new AppError('chain_unavailable', 'The blockchain network cannot be reached right now', 503)
  for (let i = 0; i < (read ? 4 : 1); i++) {
    if (i) await new Promise((r) => setTimeout(r, i < urls.length ? 50 : 300 * i + Math.random() * 200))
    const url = urls[i % urls.length], who = i % urls.length ? 'backup' : 'primary'
    try {
      await verify(e, url)
      const j = await ask(e, url, method, params)
      if (!j?.error && j?.result !== undefined) return j.result
      console.error('rpc rejected', who, method, j?.error?.code, String(j?.error?.message).slice(0, 160))
      last = new AppError('chain_error', 'The RPC rejected the request', 502)
    } catch (x) {
      if (x instanceof AppError && who === 'primary') throw x // primary RPC is on the wrong network: stop, do not let the backup hide it
      console.error('rpc', who, method, x instanceof Error ? `${x.name} ${x.message}`.slice(0, 120) : 'failed')
    }
  }
  throw last
}
function decode(e: Env, l: any): Transfer | undefined {
  if (l.removed || l.address?.toLowerCase() !== e.TOKEN_ADDRESS!.toLowerCase() || l.topics?.[0] !== TRANSFER || l.topics.length !== 3) return
  const amount = BigInt(l.data)
  if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) return
  return { tx: l.transactionHash.toLowerCase(), log: Number(l.logIndex), from: unpad(l.topics[1]), to: unpad(l.topics[2]), amount: Number(amount) }
}
/** All valid token transfers in one transaction, once it has enough confirmations. */
export async function transfersIn(e: Env, tx: unknown): Promise<Transfer[]> {
  if (!chainReady(e)) fail('disabled', 'Deposits are not enabled yet', 403)
  if (typeof tx !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(tx)) fail('invalid', 'Invalid transaction hash')
  const [r, head] = await Promise.all([rpc(e, 'eth_getTransactionReceipt', [tx]), rpc<string>(e, 'eth_blockNumber', [])])
  if (!r || Number(head) - Number(r.blockNumber) < Number(e.CONFIRMATIONS ?? 20)) fail('tx_pending', 'The transaction needs more confirmations', 409)
  if (r.status !== '0x1') fail('tx_failed', 'The transaction failed on the network')
  return r.logs.map((l: any) => decode(e, l)).filter(Boolean)
}
/** Widest log query tried. Public X Layer RPCs allow 100 blocks, about 100 seconds, so a normal pass fits and only catching up needs more. */
export const SCAN_STEP = 5_000
/** Fallback when the wide query is refused: read up to 20 pieces of 100 blocks per pass. */
const SMALL = 100, PIECES = 20
/** Scans for transfers into these addresses. Returns the next block to scan. */
export async function scan(e: Env, from: number | undefined, to: string[]): Promise<{ next: number; found: Transfer[] }> {
  const safe = Number(await rpc<string>(e, 'eth_blockNumber', [])) - Number(e.CONFIRMATIONS ?? 20)
  if (from === undefined) return { next: safe + 1, found: [] }
  if (from > safe) return { next: from, found: [] }
  const end = Math.min(safe, from + SCAN_STEP - 1)
  const read = async (env: Env, a: number, b: number) => (await rpc<any[]>(env, 'eth_getLogs', [{ address: e.TOKEN_ADDRESS, fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16), topics: [TRANSFER, null, to.map(pad)] }])).map((l) => decode(e, l)).filter((x): x is Transfer => !!x)
  try { return { next: end + 1, found: await read(e, from, end) } } catch (x) {
    if (!e.RPC_BACKUP || end - from < SMALL || (x instanceof AppError && x.code === 'wrong_chain')) throw x
    const swapped = { ...e, RPC_URL: e.RPC_BACKUP, RPC_BACKUP: e.RPC_URL }, found: Transfer[] = []
    let next = from
    for (let i = 0; i < PIECES && next <= end; i++) {
      const b = Math.min(end, next + SMALL - 1)
      try { found.push(...await read(swapped, next, b)) } catch (y) { if (next === from) throw y; break } // keep what was read, resume here next time
      next = b + 1
    }
    return { next, found }
  }
}
export async function balances(e: Env, address: string) {
  const [token, gas] = await Promise.all([rpc<string>(e, 'eth_call', [{ to: e.TOKEN_ADDRESS, data: '0x70a08231' + pad(address).slice(2) }, 'latest']), rpc<string>(e, 'eth_getBalance', [address, 'latest'])])
  return { usdg: Number(BigInt(token)), gasWei: BigInt(gas).toString() }
}
/** Checks that a contract exists at this address and reads its ticker. The ticker is outside text, so only plain characters pass. */
export async function coinInfo(e: Env, address: string): Promise<{ symbol: string | null }> {
  if (!e.RPC_URL) fail('disabled', 'No blockchain network is set up', 403)
  if ((await rpc<string>(e, 'eth_getCode', [address, 'latest'])).length <= 2) fail('no_contract', 'There is no contract at this address on this network')
  const raw = await rpc<string>(e, 'eth_call', [{ to: address, data: '0x95d89b41' }, 'latest']).catch(() => '0x'), h = raw.slice(2)
  const len = h.length >= 192 ? Number('0x' + h.slice(64, 128)) : 0, part = len ? h.slice(128, 128 + Math.min(len, 32) * 2) : ''
  const symbol = (part.match(/../g) ?? []).map((x) => String.fromCharCode(parseInt(x, 16))).join('')
  return { symbol: /^[\w$.-]{1,20}$/.test(symbol) ? symbol : null }
}
/** Derives Loop addresses from the PUBLIC key only: the server never holds a private key. */
export function loopAddress(xpub: string, id: number): string {
  const k = HDKey.fromExtendedKey(xpub).deriveChild(0).deriveChild(id).publicKey!
  return publicKeyToAddress(`0x${hex(secp256k1.Point.fromBytes(k).toBytes(false))}`).toLowerCase()
}
