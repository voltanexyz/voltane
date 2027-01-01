import { DatabaseSync } from 'node:sqlite'
import { Engine } from '../src/engine.ts'
import type { EngineConfig } from '../src/config.ts'
import type { Sql } from '../src/ledger.ts'

export function memSql(): Sql {
  const db = new DatabaseSync(':memory:'), cache = new Map<string, any>()
  let depth = 0
  return {
    all(q, ...p) { let s = cache.get(q); if (!s) cache.set(q, (s = db.prepare(q))); return s.all(...p).map((r: any) => ({ ...r })) },
    tx(fn) {
      const sp = `s${depth++}`; db.exec(`SAVEPOINT ${sp}`)
      try { const r = fn(); db.exec(`RELEASE ${sp}`); return r } catch (e) { db.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`); throw e } finally { depth-- }
    },
  }
}
export const T0 = Date.parse('2027-01-01T00:00:00Z'), MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
export const DS = 'deepseek-v4.1-flash', GLM = 'glm-5.3-flash'
export function setup(over: Partial<EngineConfig> = {}) {
  const clock = { t: T0 }
  const cfg: EngineConfig = { closeAt: 0, maxUsers: 30, dailyRequests: 100, globalDailyTokens: 1e9, positions: true, faucet: 50e6, posMaxUser: 100e6, posMaxTotal: 500e6, ...over }
  const e = new Engine(memSql(), cfg, () => clock.t)
  const user = (n: string, fund = true) => { const u = e.user(n); if (fund) e.faucet(u); return u }
  const run = <T>(fn: () => T) => e.run(undefined, fn)
  return { e, clock, user, run }
}
export const code = (c: string) => (err: any) => { if (err.code !== c) throw new Error(`harusnya ${c}, dapat ${err.code}: ${err.message}`); return true }
