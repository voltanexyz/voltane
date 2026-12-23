// Pre-mainnet checks. Read only, sends no transactions, and never prints keys.
// node scripts/preflight.mjs         check every setting
// node scripts/preflight.mjs --ai    also run real AI calls to Vikey (uses a little Vikey balance)
import { existsSync, readFileSync } from 'node:fs'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from '@scure/bip39'
import { createPublicClient, erc20Abi, http, isAddress } from 'viem'
import { MODELS } from '../src/models.ts'

const all = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*)\/\/[^\n"]*$/gm, ',$1').replace(/"(\s+)\/\/[^\n]*$/gm, '"'))
const v = all.env.mainnet.vars, t = all.env.testnet.vars, file = 'secrets/mainnet.txt'
const secrets = existsSync(file) ? readFileSync(file, 'utf8') : '', sec = (k) => new RegExp(`^${k}='(.+)'`, 'm').exec(secrets)?.[1] ?? ''
const same = (a, b) => a.toLowerCase() === b.toLowerCase()
let bad = 0
const say = (ok, name, why) => { if (!ok) bad++; console.log(`${ok ? '  OK   ' : ' TODO  '} ${name}${ok ? '' : `: ${why}`}`) }
const attempt = async (name, fn) => { try { const why = await fn(); say(!why, name, why) } catch (e) { say(false, name, String(e.shortMessage ?? e.message).slice(0, 160)) } }

await attempt('Closing date', () => { const d = (Date.parse(v.CLOSE_AT) - Date.now()) / 864e5; return !v.CLOSE_AT ? 'set CLOSE_AT' : !Number.isFinite(d) ? 'invalid format, e.g. 2027-01-10T12:00:00Z' : d <= 0 ? 'already passed' : d > 14 ? `still ${Math.round(d)} days away, but the plan is 1-7 days` : '' })
await attempt('Mainnet key file', () => !secrets ? 'run: npm run keys -- mainnet' : !sec('SEAL_PRIVATE_JWK') || sec('ADMIN_TOKEN').length < 32 ? 'the file is incomplete' : '')
await attempt('Loop keys match', () => !v.LOOP_XPUB ? 'set LOOP_XPUB' : v.LOOP_XPUB === t.LOOP_XPUB ? 'still using the testnet key' : !sec('LOOP_MNEMONIC') ? 'Loop backup key not found' : HDKey.fromMasterSeed(mnemonicToSeedSync(sec('LOOP_MNEMONIC'))).derive("m/44'/60'/7'").publicExtendedKey !== v.LOOP_XPUB ? 'LOOP_XPUB does not match the key in the file, Loop funds could be lost' : '')
await attempt('Privy app', async () => {
  if (!v.PRIVY_APP_ID) return 'set PRIVY_APP_ID'
  if (v.PRIVY_APP_ID === t.PRIVY_APP_ID) return 'use a Privy app separate from testnet'
  const r = await fetch(`https://auth.privy.io/api/v1/apps/${v.PRIVY_APP_ID}`, { headers: { 'privy-app-id': v.PRIVY_APP_ID }, signal: AbortSignal.timeout(10_000) })
  if (!r.ok) return 'Privy does not know this App ID'
  const j = await r.json(); return !j.wallet_auth ? 'wallet login is not enabled in the dashboard' : !j.allowed_domains?.length ? 'the domain list is still empty in the Privy dashboard' : ''
})
const pub = createPublicClient({ transport: http(v.RPC_URL, { timeout: 10_000 }) })
await attempt('Robinhood mainnet', async () => v.CHAIN_ID !== '4663' || await pub.getChainId() !== 4663 ? 'not network 4663' : '')
await attempt('Backup RPC', async () => await createPublicClient({ transport: http(v.RPC_BACKUP, { timeout: 10_000 }) }).getChainId() !== 4663 ? 'not network 4663' : '')
await attempt('USDG contract', async () => { const [s, d] = await Promise.all(['symbol', 'decimals'].map((functionName) => pub.readContract({ address: v.TOKEN_ADDRESS, abi: erc20Abi, functionName }))); return s !== 'USDG' || d !== 6 ? `read ${s}, ${d} decimals` : '' })
await attempt('Treasury address', async () => {
  const a = v.TREASURY
  if (!a) return 'set TREASURY to a new OKX address'
  if (!isAddress(a)) return 'the address has a typo'
  if (same(a, t.TREASURY)) return 'still using the testnet address'
  if (same(a, v.TOKEN_ADDRESS) || (v.COIN_ADDRESS && same(a, v.COIN_ADDRESS))) return 'this is a contract address, not a wallet'
  const code = await pub.getCode({ address: a }); if (code && code !== '0x' && !code.startsWith('0xef0100')) return 'this is a smart contract, not a regular wallet'
  return await pub.getBalance({ address: a }) === 0n ? 'no ETH yet for withdrawal gas' : ''
})
if (v.COIN_ADDRESS) await attempt('Coin address', async () => !isAddress(v.COIN_ADDRESS) ? 'the address has a typo' : !(await pub.getCode({ address: v.COIN_ADDRESS })) ? 'no contract at this address' : '')
else console.log(' INFO   Coin address is empty. That is fine, set it after launch.')
if (!v.SOCIAL_X || !v.SOCIAL_GITHUB) console.log(' INFO   The X or GitHub link is empty, so its icon opens nothing yet.')
if (v.APP_NAME === 'Project 7') console.log(' INFO   The app name is still the placeholder "Project 7".')
await attempt('Vikey API key', async () => {
  const key = sec('UPSTREAM_API_KEY'); if (!key) return `set UPSTREAM_API_KEY in ${file}`
  const H = { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, r = await fetch('https://api.vikey.ai/v1/models', { headers: H, signal: AbortSignal.timeout(15_000) })
  if (!r.ok) return `rejected by Vikey (${r.status})`
  const ids = ((await r.json()).data ?? []).map((x) => x.id), gone = MODELS.filter((m) => !ids.includes(m.upstream) && !ids.includes(m.upstream.split('/')[1]))
  if (gone.length) return `models not available: ${gone.map((m) => m.upstream).join(', ')}`
  if (process.argv.includes('--ai')) await Promise.all(MODELS.map((m) => attempt(`  ${m.name} reply`, async () => {
    const t0 = Date.now(), q = await fetch('https://api.vikey.ai/v1/chat/completions', { method: 'POST', headers: H, signal: AbortSignal.timeout(60_000), body: JSON.stringify({ model: m.upstream, max_tokens: 1024, messages: [{ role: 'user', content: 'Answer in one sentence: what is the capital of France?' }] }) })
    if (q.status === 402) return 'not enough Vikey balance'
    if (!q.ok) return `failed (${q.status})`
    const j = await q.json(), text = j.choices?.[0]?.message?.content
    if (!text) return 'empty reply, the token budget went to reasoning'
    if (!(j.usage?.total_tokens > 0)) return 'token usage was not reported'
    console.log(`        ${m.name}: ${j.usage.total_tokens} tokens, ${((Date.now() - t0) / 1000).toFixed(1)} s`); return ''
  })))
  return ''
})
console.log(bad ? `\n${bad} item(s) not ready. Do not deploy mainnet yet.` : '\nEverything is ready.')
console.log('Still check by hand: written permission from Vikey, and an offline backup of secrets/mainnet.txt.')
process.exitCode = bad ? 1 : 0
