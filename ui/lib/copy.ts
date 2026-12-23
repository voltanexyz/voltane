/** Copies text. If the browser blocks the clipboard (common in in-app browsers), falls back to the old method. Throws on failure. */
export async function copyText(v: string) {
  try { return await navigator.clipboard.writeText(v) } catch { /* fall through */ }
  const t = document.createElement('textarea'), back = document.activeElement as HTMLElement | null
  t.value = v; t.readOnly = true; t.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'
  document.body.append(t); t.select(); t.setSelectionRange(0, v.length)
  const ok = document.execCommand('copy'); t.remove(); back?.focus({ preventScroll: true })
  if (!ok) throw new Error('Copy failed')
}
