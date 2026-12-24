// Landing page: a filling station for AI tokens. Every price and volume comes from the live server.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Dispenser, Sign } from '@/components/ui/dispenser'
import { copyText } from '@/lib/copy'

export interface LandingProps { cfg: any; markets: any[]; history: Record<string, { ts: number; price: number }[]>; action: string; busy: boolean; onLogin: () => void }
const price = (m: number) => '$' + (m / 1e6).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const tok = (n: number) => n >= 1e6 ? (n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'M' : n.toLocaleString('en-US')

function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const [s, set] = useState('')
  return <button type="button" className={className} aria-label={label} onClick={() => copyText(text).then(() => set('Copied'), () => set('Copy failed')).then(() => setTimeout(() => set(''), 1500))}><span role="status">{s || 'Copy'}</span></button>
}
/** Coin contract address. Before launch it clearly says there is none, so fake CAs are easy to spot. */
const Contract = ({ ca, ticker }: { ca: string | null; ticker: string | null }) => <div className="ca"><b>CA</b>{ca ? ticker && <strong>${ticker}</strong> : <strong aria-label="Ticker hidden until launch">$****</strong>}{ca ? <><code title={ca}>{ca}</code><CopyButton text={ca} label="Copy CA" /></> : <span>Coin not launched yet</span>}</div>

function Bet({ m }: { m: any }) {
  const [at, setAt] = useState(75), exit = m.floor + ((m.list - m.floor) * at) / 100, p = ((exit - m.mark) * 5) / 1e6
  return (
    <div className="bet">
      <div><h3>Think prices will move?</h3><p>Go long or short on a model. You see your maximum loss before you open, and you can lose it all.</p></div>
      <div><label>If {m.name} goes to {price(exit)}<input type="range" min="0" max="100" value={at} onChange={(e) => setAt(Number(e.target.value))} /></label>
        <p>A long on 5M tokens makes <output className={p >= 0 ? 'up' : 'down'}>{p < 0 ? '-' : '+'}${Math.abs(p).toFixed(2)}</output> before fees</p></div>
    </div>
  )
}

function Landing({ cfg, markets, history, action, busy, onLogin }: LandingProps) {
  const [sel, setSel] = useState(markets[0].id), m = markets.find((x) => x.id === sel), real = cfg.env === 'mainnet', url = `${location.origin}/v1`
  const change = (x: any) => { const h = (history[x.id] ?? []).filter((p) => p.ts > Date.now() - 864e5); return h.length ? (x.mark / h[0].price - 1) * 100 : 0 }
  const faq: [string, React.ReactNode][] = [
    ['Is this real money?', real ? 'Yes. Balances are funded with USDG on Robinhood Chain. Only deposit what you need.' : 'Not yet. This is a test version, so balances and tokens here have no cash value.'],
    ['Who holds my funds?', 'The operator, in one treasury address you can check on the explorer. Withdrawals are sent by hand, so they are not instant.'],
    ['Can anyone read my chats?', cfg.notice.privacy],
    ['Why do prices move?', 'Prices follow trades between users. The buyback price is the floor and the issue price is the ceiling, so they never leave that range.'],
    ['How long will this run?', cfg.notice.closesAt ? <>The current schedule and what happens to balances are on the <a href="/info">Info page</a>. Read it before you deposit or buy the coin.</> : 'This service is designed to run for a short time. The closing date will be posted here before any real money comes in.'],
  ]
  return (
    <>
      <section className="fill wrap"><div>
        <div>
          <h1>Intelligence,<br />yours to trade.</h1>
          <p className="lead">{new Intl.ListFormat('en').format(markets.map((x) => x.maker))} tokens, by the million. Use what you need in chat or through your agent. Sell, rent out, or lend what remains.</p>
          <button type="button" className="go" disabled={busy} onClick={onLogin}>{action}</button>
          <Contract ca={cfg.notice.coin} ticker={cfg.notice.ticker} />
          <p className="fine">{cfg.notice.closesAt ? <>Before you deposit or buy the coin, <a href="/info">read the terms</a>.</> : cfg.notice.text}</p>
        </div>
        <Dispenser grades={markets} selected={sel} onSelect={setSel} max={Math.min(20, cfg.limits.suggestedMaxDepositUsd)} />
      </div></section>

      <section id="prices" className="band-w wrap">
        <h2>Today’s prices</h2><p className="sub">Per million tokens. The marker shows where each price sits between what we buy back for and what we sell at.</p>
        <table className="board"><thead><tr><th>Model</th><th>Price</th><th>Buyback to issue</th><th>24h change</th><th>24h volume</th></tr></thead>
          <tbody>{markets.map((x) => { const c = change(x), pos = ((x.mark - x.floor) / (x.list - x.floor)) * 100; return (
            <tr key={x.id}><td><b>{x.name}</b><small>{x.maker}</small></td><td><Sign micro={x.mark} /></td>
              <td><div className="band" aria-hidden><u style={{ left: `${pos}%` }} /></div><small style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}><span>{price(x.floor)}</span><span>{price(x.list)}</span></small></td>
              <td className={Math.abs(c) < 0.005 ? '' : c > 0 ? 'up' : 'down'}>{c > 0 ? '+' : ''}{c.toFixed(2)}%</td><td>{tok(x.volume24h)} tokens</td></tr>) })}</tbody></table>
      </section>

      <section id="uses" className="band-g wrap">
        <h2>Use it yourself, or hand it to an agent</h2>
        <div className="uses" style={{ marginTop: 32 }}>
          <div><div className="talk"><p className="msg me">How is renting different from borrowing?</p><p className="msg">Renting: unused tokens go back to the owner. Borrowing: you repay the tokens plus interest.</p></div>
            <h3>Chat</h3><p>Pick a model and ask. You pay only for the tokens each answer uses. (Sample conversation.)</p></div>
          <div><div className="code" style={{ marginBottom: 16 }}><p>OPENAI_BASE_URL={url}</p><p>OPENAI_API_KEY=sk-loop-••••••••</p><CopyButton text={url} label="Copy base URL" className="go" /></div>
            <h3>Loop</h3><p>A wallet for your agent, with its own key, balance, and daily limit. Works with tools that speak the OpenAI format.</p></div>
        </div>
        <div className="left">
          <h2>Bought too much?</h2>
          <table style={{ marginTop: 28 }}><thead><tr><th>Option</th><th>How it works</th><th>You get</th><th>Tokens come back</th></tr></thead><tbody>
            <tr><td>Sell</td><td data-l="How it works">To another user, or straight back to us</td><td data-l="You get">{price(m.bid)} per million {m.name} right now</td><td data-l="Tokens come back">No, they are sold</td></tr>
            <tr><td>Rent out</td><td data-l="How it works">Someone uses them for a set time</td><td data-l="You get">The price you ask for</td><td data-l="Tokens come back">Whatever is unused when time is up</td></tr>
            <tr><td>Lend</td><td data-l="How it works">The borrower locks 150% collateral</td><td data-l="You get">The interest you set</td><td data-l="Tokens come back">On the due date, or you keep the collateral</td></tr>
          </tbody></table>
          {cfg.features.positions && <Bet m={m} />}
        </div>
      </section>

      <section id="how" className="band-y wrap"><h2>Three stops to your first answer</h2>
        <ol className="steps">
          <li><h3>1. Connect your wallet</h3><p>You sign a message. No funds move when you log in.</p></li>
          <li><h3>2. Add {real ? 'USDG' : 'a test balance'}</h3><p>{real ? 'Send it from your wallet on Robinhood Chain.' : 'Claim it for free inside the app. It has no cash value.'} Then buy tokens for the model you want.</p></li>
          <li><h3>3. Ask something</h3><p>Open the chat, or create a Loop and paste its key into your agent.</p></li>
        </ol></section>

      <section id="faq" className="band-w wrap"><div className="faq">
        <div><h2>Before you fill up</h2><p>The full terms are in <a href="/info">Info and risks</a>.</p></div>
        <div>{faq.map(([q, a]) => <details key={q} name="faq"><summary>{q}</summary><p>{a}</p></details>)}</div>
      </div></section>
    </>
  )
}
export function start(el: HTMLElement) { const root = createRoot(el); return (p: LandingProps) => root.render(<Landing {...p} />) }
