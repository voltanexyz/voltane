// npm run dev: simulated chain + local server in one command.
import { spawn } from 'node:child_process'
import { startChain } from './fake-chain.mjs'
startChain()
const w = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', '8787'], { stdio: 'inherit' })
w.on('exit', (c) => process.exit(c ?? 0))
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => w.kill(s))
