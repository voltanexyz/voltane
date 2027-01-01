// Read only: checks that the deposit reader matches real USDG transfers on X Layer mainnet.
import assert from 'node:assert/strict'
import { scan, transfersIn, rpc, balances } from '../src/chain.ts'
const e = { CHAIN_ID: '196', RPC_URL: process.env.RPC_URL ?? 'https://rpc.xlayer.tech', RPC_BACKUP: 'https://xlayer.drpc.org', TOKEN_ADDRESS: '0x4ae46a509F6b1D9056937BA4500cb143933D2dc8', TREASURY: '0x' + '1'.repeat(40), CONFIRMATIONS: '20' }
const head = Number(await rpc(e, 'eth_blockNumber', []))
const logs = await rpc(e, 'eth_getLogs', [{ address: e.TOKEN_ADDRESS, fromBlock: '0x' + (head - 199).toString(16), toBlock: '0x' + (head - 100).toString(16), topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'] }])
assert.ok(logs.length, 'no USDG transfers in this range'); const l = logs.find((x) => BigInt(x.data) > 0n), to = '0x' + l.topics[2].slice(26)
const direct = await transfersIn(e, l.transactionHash), s = await scan(e, Number(l.blockNumber), [to])
assert.ok(direct.some((t) => t.log === Number(l.logIndex) && t.to === to && BigInt(t.amount) === BigInt(l.data))); assert.ok(s.found.some((t) => t.tx === l.transactionHash && t.log === Number(l.logIndex))); assert.ok((await balances(e, to)).usdg >= 0)
console.log(`match: ${logs.length} real transfers read, block ${head}`)
