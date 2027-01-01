// TESTNET-ONLY treasury (test USDG, no value). On mainnet, pay from your own wallet.
// node scripts/pay-testnet.mjs address | node scripts/pay-testnet.mjs <server url> <withdrawal id>
import { readFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { xLayerTestnet } from 'viem/chains'
const chain = { ...xLayerTestnet, rpcUrls: { default: { http: ['https://testrpc.xlayer.tech/terigon'] } } }
const f = readFileSync('secrets/testnet.txt', 'utf8'), get = (k) => new RegExp(`${k}='([^']+)'`).exec(f)?.[1]
const account = mnemonicToAccount(get('LOOP_MNEMONIC')), [url, id] = process.argv.slice(2)
if (url === 'address') { console.log(account.address); process.exit(0) }
if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url ?? '') || !/^\d+$/.test(id ?? '')) { console.error('usage: <server url> <withdrawal id>'); process.exit(1) }
const token = process.env.ADMIN_LOCAL ? /ADMIN_TOKEN='([^']+)'/.exec(readFileSync('.dev.vars', 'utf8'))[1] : get('ADMIN_TOKEN')
const api = async (m, p, b) => { const r = await fetch(new URL(p, url), { method: m, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: b && JSON.stringify(b) }), j = await r.json(); if (!r.ok) throw new Error(j.error); return j }
const pub = createPublicClient({ chain, transport: http() })
if ((await pub.getChainId()) !== 1952) throw new Error('Not testnet')
const cfg = await api('GET', '/api/config'), w = (await api('GET', '/api/admin/overview')).withdrawals.find((x) => x.id === Number(id))
if (cfg.env !== 'testnet' || cfg.chain.treasury?.toLowerCase() !== account.address.toLowerCase()) throw new Error('This server does not use the testnet treasury')
if (!cfg.chain.usdg) throw new Error('Deposits and withdrawals are off on this test server')
if (!w) throw new Error('That withdrawal does not exist or is already settled')
const hash = await createWalletClient({ account, chain, transport: http() }).writeContract({ address: cfg.chain.usdg, abi: parseAbi(['function transfer(address,uint256) returns (bool)']), functionName: 'transfer', args: [w.address, BigInt(w.amount)] })
console.log(`Sent: ${hash}\nWaiting for confirmations…`)
await pub.waitForTransactionReceipt({ hash, confirmations: 25 })
console.log(await api('POST', `/api/admin/withdrawals/${w.id}/paid`, { txHash: hash }))
