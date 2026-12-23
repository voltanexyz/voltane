// Test wallet for ENV=local only. Its key is created in this browser and only works on the simulated chain.
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import type { Bridge, Wal } from './bridge.ts'
type Rpc = (method: string, params: unknown[]) => Promise<any>
export function start(user: string, rpc: Rpc, changed: () => void): Bridge {
  const slot = `test-wallet:${user}`, keys: `0x${string}`[] = JSON.parse(localStorage.getItem(slot) ?? '[]')
  const wal = (k: `0x${string}`): Wal => {
    const a = privateKeyToAccount(k)
    return {
      address: a.address.toLowerCase(), label: 'Test wallet', sign: (message) => a.signMessage({ message }),
      async send(chainId, to, data) {
        const nonce = Number(await rpc('eth_getTransactionCount', [a.address, 'pending']))
        return rpc('eth_sendRawTransaction', [await a.signTransaction({ type: 'eip1559', chainId, to: to as `0x${string}`, data: data as `0x${string}`, nonce, gas: 80_000n, maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 0n })])
      },
    }
  }
  const b: Bridge = {
    ready: true, authed: true, wallets: keys.map(wal), logout: async () => {}, addLabel: 'Create test wallet',
    add() { const k = generatePrivateKey(); keys.push(k); localStorage.setItem(slot, JSON.stringify(keys)); b.wallets = keys.map(wal); changed() },
    fund: (address) => rpc('dev_fund', [address]),
  }
  return b
}
