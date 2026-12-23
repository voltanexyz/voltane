// Talks directly to the OKX Wallet extension, without the Privy window.
import { getAddress, stringToHex } from 'viem'
import type { Chain } from 'viem/chains'
import type { Wal } from './bridge.ts'
interface Provider { request(a: { method: string; params?: unknown[] }): Promise<any>; on?(e: string, f: (...a: any[]) => void): void }

let found: Provider | undefined
addEventListener('eip6963:announceProvider', (e) => { const d = (e as CustomEvent).detail; if (d?.info?.rdns === 'com.okex.wallet') found = d.provider })
dispatchEvent(new Event('eip6963:requestProvider'))
export const okx = (): Provider | undefined => found ?? (window as any).okxwallet

export async function connectOkx(): Promise<`0x${string}`> {
  const a = await okx()!.request({ method: 'eth_requestAccounts' })
  if (!a?.[0]) throw new Error('OKX did not return a wallet address')
  return getAddress(a[0])
}
export const signOkx = (address: string, message: string): Promise<string> => okx()!.request({ method: 'personal_sign', params: [stringToHex(message), address] })

/** Addresses the user already allowed for this site. Never opens a window. */
export async function okxAccounts(): Promise<string[]> { return okx() ? (await okx()!.request({ method: 'eth_accounts' }).catch(() => [])) ?? [] : [] }

export const okxWal = (raw: string, chain: Chain): Wal => {
  const address = getAddress(raw)
  const active = async () => { if (!(await okxAccounts()).some((x) => x.toLowerCase() === address.toLowerCase())) throw new Error(`Select account ${address.slice(0, 6)}…${address.slice(-4)} in OKX first`) }
  return {
    address: address.toLowerCase(), label: 'OKX Wallet',
    async sign(message) { await active(); return signOkx(address, message) },
    async send(chainId, to, data) {
      await active()
      const p = okx()!, id = `0x${chainId.toString(16)}`
      if (chainId !== chain.id) throw new Error('Wrong network')
      if (Number(await p.request({ method: 'eth_chainId' })) !== chainId) {
        try { await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: id }] }) } catch (e: any) {
          if (e?.code === 4001) throw e
          // The network is not in OKX yet: offer to add it.
          await p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: id, chainName: chain.name, nativeCurrency: chain.nativeCurrency, rpcUrls: [chain.rpcUrls.default.http[0]], blockExplorerUrls: [chain.blockExplorers!.default.url] }] })
          await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: id }] })
        }
        if (Number(await p.request({ method: 'eth_chainId' })) !== chainId) throw new Error(`Switch OKX to ${chain.name} first`)
      }
      return p.request({ method: 'eth_sendTransaction', params: [{ from: address, to, data, value: '0x0' }] })
    },
  }
}
