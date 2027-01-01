// Bundled separately (npm run ui:privy) and only loaded when Privy login is active.
import { getAccessToken, PrivyProvider, useLoginWithSiwe, usePrivy, useWallets, type ConnectedWallet } from '@privy-io/react-auth'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { xLayer, xLayerTestnet } from 'viem/chains'
import type { Bridge, Wal } from './bridge.ts'
import { connectOkx, okx, okxAccounts, okxWal, signOkx } from './okx.ts'

const wal = (w: ConnectedWallet): Wal => ({
  address: w.address.toLowerCase(), label: w.walletClientType === 'privy' ? 'Privy wallet' : w.meta?.name ?? w.walletClientType,
  sign: (m) => w.sign(m),
  async send(chainId, to, data) {
    await w.switchChain(chainId)
    const p = await w.getEthereumProvider()
    if (Number(await p.request({ method: 'eth_chainId' })) !== chainId) throw new Error('Switch your wallet to X Layer first')
    return await p.request({ method: 'eth_sendTransaction', params: [{ from: w.address, to, data, value: '0x0' }] }) as string
  },
})
export function start(el: HTMLElement, o: { appId: string; chainId: number; logo: string }, changed: () => void): Bridge {
  const b: Bridge = { ready: false, authed: false, wallets: [], logout: async () => {}, addLabel: 'Link another wallet', add() {}, token: getAccessToken }
  // The default okx.com RPC and explorer are blocked by some internet providers, so wallets get these instead.
  const at = (c: typeof xLayer | typeof xLayerTestnet, name: string, rpc: string, scan: string) => ({ ...c, name, rpcUrls: { default: { http: [rpc] } }, blockExplorers: { default: { name: 'OKLink', url: scan } } })
  const chain = o.chainId === xLayer.id ? at(xLayer, 'X Layer', 'https://rpc.xlayer.tech', 'https://www.oklink.com/x-layer') : at(xLayerTestnet, 'X Layer Testnet', 'https://testrpc.xlayer.tech/terigon', 'https://www.oklink.com/x-layer-testnet')
  function Sync() {
    const p = usePrivy(), w = useWallets(), siwe = useLoginWithSiwe(), [mine, setMine] = useState<string[]>([])
    const look = () => void okxAccounts().then(setMine)
    useEffect(() => { look(); okx()?.on?.('accountsChanged', (a) => setMine(Array.isArray(a) ? a : [])) }, [])
    const loginOkx = async (signing?: () => void) => {
      const address = await connectOkx(); signing?.()
      const message = await siwe.generateSiweMessage({ address, chainId: `eip155:${o.chainId}` })
      await siwe.loginWithSiwe({ message, signature: await signOkx(address, message) }); look()
    }
    useEffect(() => {
      Object.assign(b, {
        ready: p.ready, authed: p.ready && p.authenticated, wallets: [...mine.map((a) => okxWal(a, chain)), ...w.wallets.filter((x) => !mine.some((a) => a.toLowerCase() === x.address.toLowerCase())).map(wal)], error: undefined,
        login: () => p.login(), hasOkx: () => !!okx(), loginOkx, logout: () => p.logout(), add: () => p.connectWallet(),
        exportKey: w.wallets.some((x) => x.walletClientType === 'privy') ? () => p.exportWallet() : undefined,
      } satisfies Partial<Bridge>)
      changed()
    }, [p.ready, p.authenticated, p.user?.id, w.ready, w.wallets.map((x) => x.address).join(), mine.join()])
    return null
  }
  const broken = (e: unknown) => { b.error = e instanceof Error ? e.message : 'Privy failed to load'; changed() }
  createRoot(el, { onUncaughtError: broken }).render(
    <PrivyProvider appId={o.appId} config={{
      defaultChain: chain, supportedChains: [chain],
      loginMethods: ['wallet'],
      embeddedWallets: { ethereum: { createOnLogin: 'off' }, showWalletUIs: true },
      appearance: { theme: 'light', accentColor: '#2563eb', logo: o.logo, walletChainType: 'ethereum-only',
        walletList: ['okx_wallet'] }, // OKX only
    }}><Sync /></PrivyProvider>)
  setTimeout(() => { if (!b.ready && !b.error) broken(new Error('The login service is not responding. Check your internet connection and reload.')) }, 20_000)
  return b
}
