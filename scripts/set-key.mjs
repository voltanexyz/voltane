// Saves the Vikey API key to a local env file. The key is never shown or logged.
// node scripts/set-key.mjs [file]   (default: .dev.vars)
import { readFileSync, writeFileSync } from 'node:fs'
const file = process.argv[2] ?? '.dev.vars', inp = process.stdin
const read = () => new Promise((done) => {
  let s = ''; inp.setEncoding('utf8'); if (inp.isTTY) inp.setRawMode(true)
  const end = () => { if (inp.isTTY) inp.setRawMode(false); inp.pause(); console.log(); done(s) }
  inp.on('end', end)
  inp.on('data', (d) => { for (const c of d.replace(/\x1b\[20[01]~/g, '')) { if (c === '\x03') { console.log('\nCancelled'); process.exit(1) } if (c === '\r' || c === '\n') { inp.removeAllListeners(); return end() } if (c === '\b' || c === '\x7f') s = s.slice(0, -1); else s += c } })
})
process.stdout.write('Paste the Vikey API key, then press Enter (it stays hidden): ')
const key = (await read()).trim().replace(/^UPSTREAM_API_KEY=/, '').replace(/^(['"])(.*)\1$/, '$2').trim()
if (!/^[\x21-\x7e]{12,}$/.test(key) || /['"\\]/.test(key)) { console.error('That does not look like an API key. Nothing was changed.'); process.exit(1) }
const old = readFileSync(file, 'utf8'), line = `UPSTREAM_API_KEY='${key}'`
writeFileSync(file, /^UPSTREAM_API_KEY=.*$/m.test(old) ? old.replace(/^UPSTREAM_API_KEY=.*$/m, () => line) : `${old.trimEnd()}\n${line}\n`)
console.log(`Saved to ${file} (${key.length} characters).`)
