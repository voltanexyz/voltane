import { LIT, SEGMENTS } from '@/lib/segments'

/** Seven-segment readout, drawn like a fuel dispenser display. Unlit segments stay faintly visible. */
export function Digits({ value, label, small }: { value: string; label: string; small?: boolean }) {
  return (
    <div className={small ? 'digits sm' : 'digits'} role="img" aria-label={label}>
      {[...value].map((c, i) => c === '.'
        ? <svg key={i} viewBox="0 0 7 36" aria-hidden><rect x="1" y="31" width="4" height="4" /></svg>
        : <svg key={i} viewBox="-2 0 25 36" aria-hidden><g transform="skewX(-4) translate(2 0)">{Object.entries(SEGMENTS).map(([k, p]) => <polygon key={k} points={p} opacity={LIT[c]?.includes(k) ? 1 : 0.07} />)}</g></svg>)}
    </div>
  )
}
