// Generates your own keys. Output only goes to a git-ignored file and is never printed.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from '@scure/bip39'
import { english, generateMnemonic } from 'viem/accounts'

const target = process.argv[2] ?? 'local'
if (!['local', 'testnet', 'mainnet'].includes(target)) { console.error('usage: npm run keys -- local|testnet|mainnet'); process.exit(1) }
const file = target === 'local' ? '.dev.vars' : `secrets/${target}.txt`
if (existsSync(file)) { console.error(`${file} already exists, not overwritten.`); process.exit(1) }
const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey)
const lines = [`SEAL_PRIVATE_JWK='${JSON.stringify({ kty, crv, x, y, d })}'`, `ADMIN_TOKEN='${randomBytes(32).toString('hex')}'`]
if (target === 'local') lines.push(`DEV_SECRET='${randomBytes(32).toString('hex')}'`)
else {
  const words = generateMnemonic(english)
  const xpub = HDKey.fromMasterSeed(mnemonicToSeedSync(words)).derive("m/44'/60'/7'").publicExtendedKey
  lines.push('', '# Loop backup key. KEEP OFFLINE, never upload it to a server or send it to anyone:', `LOOP_MNEMONIC='${words}'`, '', '# Safe to publish, paste into wrangler.jsonc:', `LOOP_XPUB='${xpub}'`)
  if (target === 'mainnet') lines.splice(2, 0, '', '# Paste the Vikey API key between the quotes:', "UPSTREAM_API_KEY=''")
  mkdirSync('secrets', { recursive: true })
}
writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 })
console.log(`Keys written to ${file}`)
