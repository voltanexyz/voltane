// Ephemeral ECDH P-256 + HKDF-SHA256 + AES-256-GCM. Used by server and client.
export const SCHEME = 'ECDH-P256 + HKDF-SHA256 + AES-256-GCM'
const INFO = 'p7-seal-v1', enc = new TextEncoder(), dec = new TextDecoder()
const b64 = (b: ArrayBuffer | Uint8Array) => { let s = ''; for (const x of new Uint8Array(b as ArrayBuffer)) s += String.fromCharCode(x); return btoa(s) }
const raw = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
export interface Envelope { v: 1; kid: string; epk: string; salt: string; iv: string; ct: string }
export interface Sealed { iv: string; ct: string }

const point = (k: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey('raw', k, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
async function derive(priv: CryptoKey, pub: CryptoKey, salt: Uint8Array<ArrayBuffer>) {
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub } as any, priv, 256)
  const k = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(INFO) }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
const aad = (dir: 'req' | 'res', kid: string) => enc.encode(`${INFO}|${dir}|${kid}`)

export interface ServerKey { priv: CryptoKey; publicKey: string; kid: string }
export async function loadServerKey(jwkText: string): Promise<ServerKey> {
  const j = JSON.parse(jwkText)
  const priv = await crypto.subtle.importKey('jwk', { ...j, key_ops: ['deriveBits'], ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  const un = (s: string) => raw(s.replace(/-/g, '+').replace(/_/g, '/'))
  const pub = new Uint8Array(65); pub[0] = 4; pub.set(un(j.x), 1); pub.set(un(j.y), 33)
  const id = new Uint8Array(await crypto.subtle.digest('SHA-256', pub)).slice(0, 8)
  return { priv, publicKey: b64(pub), kid: [...id].map((x) => x.toString(16).padStart(2, '0')).join('') }
}
/** client: seal the message. Keep `key` to open the reply. */
export async function sealRequest(publicKey: string, kid: string, body: unknown): Promise<{ envelope: Envelope; key: CryptoKey }> {
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await derive(eph.privateKey, await point(raw(publicKey)), salt)
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad('req', kid) }, key, enc.encode(JSON.stringify(body)))
  return { envelope: { v: 1, kid, epk: b64(await crypto.subtle.exportKey('raw', eph.publicKey) as ArrayBuffer), salt: b64(salt), iv: b64(iv), ct: b64(ct) }, key }
}
/** client: open the reply */
export async function openResponse<T = any>(key: CryptoKey, kid: string, s: Sealed): Promise<T> {
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw(s.iv), additionalData: aad('res', kid) }, key, raw(s.ct))))
}
/** server: open the message */
export async function openRequest(sk: ServerKey, e: Envelope): Promise<{ body: any; key: CryptoKey }> {
  const key = await derive(sk.priv, await point(raw(e.epk)), raw(e.salt))
  return { key, body: JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw(e.iv), additionalData: aad('req', sk.kid) }, key, raw(e.ct)))) }
}
/** server: seal the reply */
export async function sealResponse(key: CryptoKey, kid: string, body: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad('res', kid) }, key, enc.encode(JSON.stringify(body)))) }
}
