import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Digits } from './digits'

export interface Grade { id: string; name: string; ask: number; floor: number }
const PER_CHAT = 1_000
const pad = (n: number, d: number) => n.toFixed(d).padStart(d + 3, ' ')
const money = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
/** Station-style price: the last digit is raised. */
export function Sign({ micro }: { micro: number }) { const s = (micro / 1e6).toFixed(3); return <span className="sign" aria-label={`$${s}`}><span aria-hidden>${s.slice(0, -1)}<sup>{s.slice(-1)}</sup></span></span> }

const Hose = () => (
  <svg className="hose" viewBox="0 0 110 470" fill="none" aria-hidden>
    <path d="M0 40h34c34 0 50 26 50 70v240c0 44-14 66-36 66s-30-20-26-56l8-94" stroke="var(--deep)" strokeWidth="13" strokeLinecap="round" />
    <path d="M-4 170h16l30 12v26h10v52H20v-46L-4 194z" fill="var(--accent)" /><path d="M42 214h22v34H42" stroke="var(--deep)" strokeWidth="6" />
  </svg>
)

/** Works out what an amount buys at live prices. Hold the button to run it up, like a real pump. */
export function Dispenser({ grades, selected, onSelect, max }: { grades: Grade[]; selected: string; onSelect: (id: string) => void; max: number }) {
  const g = grades.find((x) => x.id === selected)!, [usd, setUsd] = useState(0), [on, setOn] = useState(false), raf = useRef(0), now = useRef(0)
  const tokens = (usd * 1e6) / g.ask, quick = [1, 2, 5, 10, 20].filter((x) => x <= max).slice(-3)
  const set = (n: number) => { now.current = n; setUsd(n) }
  const stop = () => { cancelAnimationFrame(raf.current); setOn(false) }
  const run = (step: (dt: number, held: number) => number, end: number) => {
    cancelAnimationFrame(raf.current); const t0 = performance.now(); let last = t0
    const tick = (t: number) => { const n = Math.max(0, step((t - last) / 1000, (t - t0) / 1000)); last = t; if (end >= now.current ? n >= end : n <= end) { set(end); return setOn(false) } set(n); raf.current = requestAnimationFrame(tick) }
    raf.current = requestAnimationFrame(tick)
  }
  const to = (end: number) => { if (matchMedia('(prefers-reduced-motion: reduce)').matches) { cancelAnimationFrame(raf.current); return set(end) } const from = now.current; run((_, held) => from + (end - from) * Math.min(1, held / 0.7), end) }
  const hold = () => { if (now.current >= max) set(0); setOn(true); run((dt, held) => now.current + dt * (0.6 + held * 1.6), max) }
  const key = (e: KeyboardEvent) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) hold() } }
  useEffect(() => { to(Math.min(5, max)); return () => cancelAnimationFrame(raf.current) }, [])
  return (
    <div className="unit">
      <Hose />
      <div className="lcd">
        <div><span>This sale<br />US dollars</span><Digits value={pad(usd, 2)} label={money(usd)} /></div>
        <div><span>Million<br />tokens</span><Digits small value={pad(tokens, 3)} label={`${tokens.toFixed(3)} million tokens`} /></div>
      </div>
      <div className="grades" role="group" aria-label="Model">{grades.map((x) => <button key={x.id} type="button" aria-pressed={x.id === selected} onClick={() => onSelect(x.id)}><span>{x.name}</span><Sign micro={x.ask} /></button>)}</div>
      <button type="button" className="hold" data-on={on || undefined} onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); hold() }} onPointerUp={stop} onPointerCancel={stop} onKeyDown={key} onKeyUp={stop} onBlur={stop} onContextMenu={(e) => e.preventDefault()}>{on ? 'Filling' : 'Hold to fill'}</button>
      <div className="quick">{quick.map((x) => <button key={x} type="button" className="alt" onClick={() => to(x)}>${x}</button>)}<button type="button" className="alt" onClick={() => to(0)}>Clear</button></div>
      <dl className="receipt"><div><dt>Enough for about</dt><dd>{Math.floor((tokens * 1e6) / PER_CHAT).toLocaleString('en-US')} chats</dd></div><div><dt>Buyback value if unused</dt><dd>{money((tokens * g.floor) / 1e6)}</dd></div></dl>
    </div>
  )
}
