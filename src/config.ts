export interface Env {
  ENGINE: DurableObjectNamespace<import('./durable.ts').EngineDO>
  ENV: string; APP_NAME: string; CLOSE_AT?: string; ALLOWED_ORIGINS?: string; SITE_HOST?: string
  MAX_USERS?: string; DAILY_REQUESTS?: string; GLOBAL_DAILY_TOKENS?: string; POSITIONS?: string; FAUCET_USD?: string
  POS_MAX_USER_USD?: string; POS_MAX_TOTAL_USD?: string; DEPOSIT_MAX_USD?: string
  CHAIN_ID?: string; RPC_URL?: string; RPC_BACKUP?: string; TOKEN_ADDRESS?: string; TREASURY?: string; CONFIRMATIONS?: string; LOOP_XPUB?: string
  COIN_ADDRESS?: string; COIN_TICKER?: string; ADMIN_WALLET?: string; SOCIAL_X?: string; SOCIAL_GITHUB?: string
  PRIVY_APP_ID?: string; UPSTREAM_BASE_URL?: string
  FALLBACK_BASE_URL?: string; FALLBACK_MODELS?: string
  // secrets
  UPSTREAM_API_KEY?: string; FALLBACK_API_KEY?: string; SEAL_PRIVATE_JWK?: string; ADMIN_TOKEN?: string; DEV_SECRET?: string
}
export interface EngineConfig {
  closeAt: number; maxUsers: number; dailyRequests: number; globalDailyTokens: number
  positions: boolean; faucet: number; posMaxUser: number; posMaxTotal: number
}
const usd = (v: string | undefined, d: number) => Math.round(Number(v ?? d) * 1e6)
export const closeAt = (e: Env) => { const t = Date.parse(e.CLOSE_AT ?? ''); return Number.isFinite(t) ? t : 0 }
export const isMainnet = (e: Env) => e.ENV === 'mainnet'

export const engineConfig = (e: Env): EngineConfig => ({
  closeAt: closeAt(e), maxUsers: Number(e.MAX_USERS ?? 30), dailyRequests: Number(e.DAILY_REQUESTS ?? 100),
  globalDailyTokens: Number(e.GLOBAL_DAILY_TOKENS ?? 5_000_000), positions: e.POSITIONS === 'on',
  faucet: isMainnet(e) ? 0 : usd(e.FAUCET_USD, 0), posMaxUser: usd(e.POS_MAX_USER_USD, 1), posMaxTotal: usd(e.POS_MAX_TOTAL_USD, 10),
})

/** The coin as everyone may see it. The ticker stays out of every response until an address is published. */
export function publicCoin(e: Env, stored?: string): { address: string; ticker: string | null } | null {
  const address = stored ?? e.COIN_ADDRESS ?? ''
  return /^0x[0-9a-fA-F]{40}$/.test(address) ? { address, ticker: /^[A-Z0-9]{1,10}$/.test(e.COIN_TICKER ?? '') ? e.COIN_TICKER! : null } : null
}

/** Accepts a full link or just the name. '' = none, null = not valid. */
export const xLink = (v: string) => { const t = v.trim(), m = /^(?:(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/|@)?(\w{1,15})\/?(?:\?\S*)?$/i.exec(t); return !t ? '' : m ? `https://x.com/${m[1]}` : null }
export const githubLink = (v: string) => { const t = v.trim(), m = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?([a-z\d][a-z\d-]{0,38}(?:\/[\w.-]{1,100})?)\/?$/i.exec(t); return !t ? '' : m ? `https://github.com/${m[1]}` : null }
/** Links saved at /admin win over the config file. */
export function publicSocial(e: Env, stored?: string): { x: string | null; github: string | null } {
  const s = stored ? JSON.parse(stored) : { x: e.SOCIAL_X ?? '', github: e.SOCIAL_GITHUB ?? '' }
  return { x: xLink(s.x) || null, github: githubLink(s.github) || null }
}

/** What is still missing. Mainnet rejects every action until this list is empty. */
export function missing(e: Env): string[] {
  const need: string[] = []
  const addr = (v?: string) => /^0x[0-9a-fA-F]{40}$/.test(v ?? '')
  if (!e.SEAL_PRIVATE_JWK) need.push('SEAL_PRIVATE_JWK')
  if (!e.ADMIN_TOKEN || e.ADMIN_TOKEN.length < 32) need.push('ADMIN_TOKEN')
  if (e.ENV === 'local') { if (!e.DEV_SECRET) need.push('DEV_SECRET'); return need }
  if (!e.PRIVY_APP_ID) need.push('PRIVY_APP_ID')
  if (!isMainnet(e)) return need
  if (e.CLOSE_AT && !closeAt(e)) need.push('CLOSE_AT') // optional: empty = no closing date
  if (!e.UPSTREAM_API_KEY) need.push('UPSTREAM_API_KEY')
  if (!addr(e.TREASURY)) need.push('TREASURY')
  if (!addr(e.TOKEN_ADDRESS)) need.push('TOKEN_ADDRESS')
  if (!e.RPC_URL) need.push('RPC_URL')
  if (!e.LOOP_XPUB) need.push('LOOP_XPUB')
  if (e.ALLOWED_ORIGINS?.includes('*')) // empty = only the built-in frontend on the same origin
    need.push('ALLOWED_ORIGINS')
  return need
}
