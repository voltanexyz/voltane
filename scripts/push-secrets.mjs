// Uploads secrets from secrets/<env>.txt to Cloudflare. Values are never printed. LOOP_MNEMONIC is never sent.
// node scripts/push-secrets.mjs <testnet|mainnet>
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const env = process.argv[2]
if (!['testnet', 'mainnet'].includes(env)) { console.error('usage: node scripts/push-secrets.mjs testnet|mainnet'); process.exit(1) }
const f = readFileSync(`secrets/${env}.txt`, 'utf8'), out = {}
for (const k of ['SEAL_PRIVATE_JWK', 'ADMIN_TOKEN', 'UPSTREAM_API_KEY']) { const x = new RegExp(`^${k}='(.+)'`, 'm').exec(f)?.[1]; if (x) out[k] = x.trim() }
const need = env === 'mainnet' ? 3 : 2
if (Object.keys(out).length < need) { console.error(`Keys are incomplete. Found: ${Object.keys(out).join(', ') || 'none'}`); process.exit(1) }
const r = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'secret', 'bulk', '--env', env], { input: JSON.stringify(out), encoding: 'utf8' })
if (r.status) { console.error('Could not upload the keys. Make sure you are logged in to Cloudflare and the app is deployed.'); process.exit(1) }
console.log(`Installed on ${env}: ${Object.keys(out).join(', ')}`)
