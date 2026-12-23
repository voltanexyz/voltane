import { fail } from './util.ts'

export type Row = Record<string, any>
export interface Sql { all(q: string, ...p: any[]): Row[]; tx<T>(fn: () => T): T }

export const USD = 'USD'
/** System accounts that may go negative: sources and sinks outside the ledger. No other account may ever go negative. */
const SOURCES = new Set(['sys:external', 'sys:issuer', 'sys:faucet'])

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, subject TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, faucet_at INTEGER NOT NULL DEFAULT 0, day TEXT NOT NULL DEFAULT '', requests INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS wallets(address TEXT PRIMARY KEY, user TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS nonces(nonce TEXT PRIMARY KEY, user TEXT NOT NULL, message TEXT NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS balances(acct TEXT NOT NULL, asset TEXT NOT NULL, amount INTEGER NOT NULL, owner TEXT NOT NULL DEFAULT '', PRIMARY KEY(acct, asset)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS balances_owner ON balances(owner)`,
  `CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, frm TEXT NOT NULL, too TEXT NOT NULL, asset TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0), kind TEXT NOT NULL, ref TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS journal_frm ON journal(frm)`,
  `CREATE INDEX IF NOT EXISTS journal_too ON journal(too)`,
  `CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, model TEXT NOT NULL, side TEXT NOT NULL, price INTEGER NOT NULL, qty INTEGER NOT NULL, remaining INTEGER NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS orders_book ON orders(status, model, side, price)`,
  `CREATE TABLE IF NOT EXISTS trades(id INTEGER PRIMARY KEY AUTOINCREMENT, model TEXT NOT NULL, side TEXT NOT NULL, price INTEGER NOT NULL, qty INTEGER NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS trades_model ON trades(model, id)`,
  `CREATE TABLE IF NOT EXISTS marks(model TEXT NOT NULL, ts INTEGER NOT NULL, price INTEGER NOT NULL, PRIMARY KEY(model, ts)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS rent_offers(id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, model TEXT NOT NULL, qty INTEGER NOT NULL, hours INTEGER NOT NULL, price INTEGER NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS rentals(id INTEGER PRIMARY KEY AUTOINCREMENT, offer INTEGER NOT NULL, owner TEXT NOT NULL, renter TEXT NOT NULL, model TEXT NOT NULL, qty INTEGER NOT NULL, price INTEGER NOT NULL, starts INTEGER NOT NULL, ends INTEGER NOT NULL, status TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS loan_offers(id INTEGER PRIMARY KEY AUTOINCREMENT, lender TEXT NOT NULL, model TEXT NOT NULL, qty INTEGER NOT NULL, days INTEGER NOT NULL, bps INTEGER NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS loans(id INTEGER PRIMARY KEY AUTOINCREMENT, offer INTEGER NOT NULL, lender TEXT NOT NULL, borrower TEXT NOT NULL, model TEXT NOT NULL, qty INTEGER NOT NULL, interest INTEGER NOT NULL, collateral INTEGER NOT NULL, starts INTEGER NOT NULL, due INTEGER NOT NULL, status TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS positions(id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, model TEXT NOT NULL, side TEXT NOT NULL, size INTEGER NOT NULL, entry INTEGER NOT NULL, collateral INTEGER NOT NULL, fee INTEGER NOT NULL, status TEXT NOT NULL, opened INTEGER NOT NULL, closed INTEGER, exit INTEGER, pnl INTEGER)`,
  `CREATE TABLE IF NOT EXISTS loops(id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL, daily INTEGER NOT NULL, key_hash TEXT UNIQUE NOT NULL, hint TEXT NOT NULL, address TEXT, day TEXT NOT NULL DEFAULT '', spent INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS loops_address ON loops(address)`,
  `CREATE TABLE IF NOT EXISTS holds(id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, home TEXT NOT NULL, model TEXT NOT NULL, own INTEGER NOT NULL, parts TEXT NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS withdrawals(id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, address TEXT NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, tx TEXT)`,
  `CREATE TABLE IF NOT EXISTS onchain(tx TEXT NOT NULL, log INTEGER NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, amount INTEGER NOT NULL, target TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(tx, log)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS idem(k TEXT PRIMARY KEY, res TEXT NOT NULL, ts INTEGER NOT NULL)`,
]

export class Ledger {
  sql: Sql; now: () => number
  constructor(sql: Sql, now: () => number) { this.sql = sql; this.now = now; for (const s of SCHEMA) sql.all(s) }

  bal(acct: string, asset: string): number {
    return this.sql.all('SELECT amount FROM balances WHERE acct=? AND asset=?', acct, asset)[0]?.amount ?? 0
  }
  /** The only way a balance changes. Always double-entry, so each asset always sums to zero. */
  move(from: string, to: string, asset: string, amount: number, kind: string, ref: string | number = '', owner = '') {
    if (!Number.isSafeInteger(amount) || amount < 0) throw new Error(`invalid ledger amount: ${amount}`)
    if (amount === 0 || from === to) return
    const left = this.bal(from, asset) - amount
    if (left < 0 && !SOURCES.has(from)) {
      if (from === 'sys:vault') fail('vault_full', 'The vault reserve is too low for this position')
      if (from.startsWith('sys:') || !/^(u|loop):/.test(from)) throw new Error(`insufficient balance: ${from} ${asset}`)
      fail(asset === USD ? 'insufficient_usd' : 'insufficient_credits', asset === USD ? 'Not enough USD balance' : 'Not enough model credits')
    }
    this.set(from, asset, left, '')
    this.set(to, asset, this.bal(to, asset) + amount, owner)
    this.sql.all('INSERT INTO journal(ts,frm,too,asset,amount,kind,ref) VALUES(?,?,?,?,?,?,?)', this.now(), from, to, asset, amount, kind, String(ref))
  }
  private set(acct: string, asset: string, amount: number, owner: string) {
    if (!Number.isSafeInteger(amount)) throw new Error('balance exceeds the safe integer range')
    if (amount === 0) this.sql.all('DELETE FROM balances WHERE acct=? AND asset=?', acct, asset)
    else this.sql.all(`INSERT INTO balances(acct,asset,amount,owner) VALUES(?,?,?,?) ON CONFLICT(acct,asset) DO UPDATE SET amount=excluded.amount`, acct, asset, amount, owner)
  }
  /** Reconciles balances with the journal. Empty array = healthy. */
  audit(): string[] {
    const bad: string[] = []
    for (const r of this.sql.all('SELECT asset, SUM(amount) s FROM balances GROUP BY asset HAVING s<>0')) bad.push(`total ${r.asset} = ${r.s}`)
    for (const r of this.sql.all('SELECT acct, asset, amount FROM balances WHERE amount<0')) if (!SOURCES.has(r.acct)) bad.push(`${r.acct} ${r.asset} minus`)
    for (const r of this.sql.all(`SELECT acct, asset, SUM(a) s FROM (
        SELECT too acct, asset, amount a FROM journal UNION ALL SELECT frm, asset, -amount FROM journal
        UNION ALL SELECT acct, asset, -amount FROM balances) GROUP BY acct, asset HAVING s<>0`)) bad.push(`jurnal ${r.acct} ${r.asset} selisih ${r.s}`)
    return bad
  }
}
