/** One shape for every login method: Privy on testnet/mainnet, a test wallet locally. */
export interface Wal {
  address: string; label: string
  sign(message: string): Promise<string>
  /** Sends a transaction on the app's network. Returns the hash. */
  send(chainId: number, to: string, data: string): Promise<string>
}
export interface Bridge {
  ready: boolean; authed: boolean; wallets: Wal[]; error?: string
  login?(): void
  /** True once the OKX extension (or the OKX in-app browser) is found. */
  hasOkx?(): boolean
  /** Login through OKX without the Privy window. `signing` runs after the connection is approved. */
  loginOkx?(signing?: () => void): Promise<void>
  logout(): Promise<void>
  token?(): Promise<string | null>
  addLabel: string; add(): void
  exportKey?(): Promise<void>
  /** Local only: funds the test wallet with simulated USDG. */
  fund?(address: string): Promise<void>
}
/** Calldata for transfer(address,uint256) on the token contract. */
export function transferData(to: string, amount: number): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(to) || !Number.isSafeInteger(amount) || amount <= 0) throw new Error('Invalid destination or amount')
  return '0xa9059cbb' + to.slice(2).toLowerCase().padStart(64, '0') + amount.toString(16).padStart(64, '0')
}
