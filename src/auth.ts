import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTVerifyGetKey } from 'jose'
import type { Env } from './config.ts'
import { fail, sameSecret } from './util.ts'

let jwks: { app: string; get: JWTVerifyGetKey } | undefined
const devKey = (e: Env) => new TextEncoder().encode(e.DEV_SECRET)

/** Returns the user identity from a token, or 401. Only tests pass `keys`. */
export async function subject(e: Env, req: Request, keys?: JWTVerifyGetKey): Promise<string> {
  const token = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1]
  if (!token) return fail('unauthenticated', 'Sign in to continue', 401)
  try {
    if (e.ENV === 'local') {
      const { payload } = await jwtVerify(token, devKey(e), { issuer: 'local-dev', algorithms: ['HS256'] })
      return `dev:${payload.sub}`
    }
    const app = e.PRIVY_APP_ID!
    if (!keys && jwks?.app !== app) jwks = { app, get: createRemoteJWKSet(new URL(`https://auth.privy.io/api/v1/apps/${encodeURIComponent(app)}/jwks.json`)) }
    const { payload } = await jwtVerify(token, keys ?? jwks!.get, { issuer: 'privy.io', audience: app, algorithms: ['ES256'], requiredClaims: ['sub', 'exp'] })
    return payload.sub!
  } catch { return fail('unauthenticated', 'Your session is invalid or has expired', 401) }
}
export async function devToken(e: Env, name: string) {
  if (e.ENV !== 'local') fail('not_found', 'Not found', 404)
  return new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setIssuer('local-dev').setSubject(name).setExpirationTime('1d').sign(devKey(e))
}
export async function requireAdmin(e: Env, req: Request) {
  const t = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? ''
  if (!e.ADMIN_TOKEN || !(await sameSecret(t, e.ADMIN_TOKEN))) fail('forbidden', 'Operators only', 403)
}
