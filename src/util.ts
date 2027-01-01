export class AppError extends Error {
  code: string; status: number
  constructor(code: string, message: string, status = 400) { super(message); this.code = code; this.status = status }
}
export const fail = (code: string, message: string, status = 400): never => { throw new AppError(code, message, status) }

const M = 1_000_000n
/** micro-USD value of qty tokens at a price per 1M tokens */
export const valueDown = (qty: number, price: number) => Number((BigInt(qty) * BigInt(price)) / M)
export const valueUp = (qty: number, price: number) => Number((BigInt(qty) * BigInt(price) + M - 1n) / M)
/** most tokens that usd can buy so that valueUp(qty) <= usd */
export const qtyFor = (usd: number, price: number) => Number((BigInt(usd) * M) / BigInt(price))

export function int(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) fail('invalid', `${name} must be a whole number between ${min} and ${max}`)
  return v as number
}
export function text(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) fail('invalid', `Invalid ${name}`)
  return (v as string).trim()
}
export const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, '0')).join('')
export const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
export const randomHex = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)))
/** secret comparison: hash first so timing does not depend on the content */
export async function sameSecret(a: string, b: string) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)])
  let d = 0
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i)
  return d === 0
}
