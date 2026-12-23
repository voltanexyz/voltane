// Moves USDG from Loop addresses to the treasury. Run by the operator locally; each address needs a little ETH.
// node scripts/sweep.mjs <testnet|mainnet> <idLoop,idLoop> [--send]     (dry run without --send)
import { readFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, defineChain, erc20Abi, formatEther, formatUnits, http } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
const [env, ids, flag] = process.argv.slice(2)
if (!['testnet', 'mainnet'].includes(env) || !/^\d+(,\d+)*$/.test(ids ?? '')) { console.error('usage: node scripts/sweep.mjs mainnet 1,2 [--send]'); process.exit(1) }
const words = /LOOP_MNEMONIC='([^']+)'/.exec(readFileSync(`secrets/${env}.txt`, 'utf8'))?.[1]
const cfg = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*)\/\/[^\n"]*$/gm, ',$1').replace(/"(\s+)\/\/[^\n]*$/gm, '"')).env[env].vars
if (!cfg.TREASURY || !cfg.TOKEN_ADDRESS) { console.error('TREASURY and TOKEN_ADDRESS are not set in wrangler.jsonc'); process.exit(1) }
const chain = defineChain({ id: Number(cfg.CHAIN_ID), name: 'Robinhood Chain', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [cfg.RPC_URL] } } })
const pub = createPublicClient({ chain, transport: http() })
if (await pub.getChainId() !== chain.id) throw new Error('The RPC points to the wrong network')
for (const id of ids.split(',').map(Number)) {
  const account = mnemonicToAccount(words, { path: `m/44'/60'/7'/0/${id}` })
  const [usdg, eth] = await Promise.all([pub.readContract({ address: cfg.TOKEN_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }), pub.getBalance({ address: account.address })])
  console.log(`Loop ${id} ${account.address}: ${formatUnits(usdg, 6)} USDG, ${formatEther(eth)} ETH`)
  if (!usdg || flag !== '--send') continue
  const hash = await createWalletClient({ account, chain, transport: http() }).writeContract({ address: cfg.TOKEN_ADDRESS, abi: erc20Abi, functionName: 'transfer', args: [cfg.TREASURY, usdg] })
  console.log('  sent', hash, (await pub.waitForTransactionReceipt({ hash })).status)
}
