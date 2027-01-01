import type { Env } from './config.ts'
import { isMainnet } from './config.ts'
import type { Model } from './models.ts'
import { AppError, fail } from './util.ts'

const ROLES = new Set(['system', 'developer', 'user', 'assistant', 'tool'])
export interface Ask { messages: any[]; max_tokens: number; extra: Record<string, unknown>; est: number }

/** Filters the request: only known fields are forwarded, and the maximum cost is computed up front. */
export function parseAsk(b: any, maxOut: number, maxBytes: number): Ask {
  if (!Array.isArray(b?.messages) || !b.messages.length || b.messages.length > 400) fail('invalid', 'Invalid messages')
  for (const m of b.messages) {
    if (!m || !ROLES.has(m.role)) fail('invalid', 'Invalid message role')
    const parts = Array.isArray(m.content)
    if (parts ? m.content.some((p: any) => p?.type !== 'text' || typeof p.text !== 'string') : typeof m.content !== 'string' && !(m.content == null && m.tool_calls)) fail('invalid', 'Only text messages are supported')
  }
  const want = b.max_completion_tokens ?? b.max_tokens ?? maxOut
  if (!Number.isInteger(want) || want < 1) fail('invalid', 'Invalid max_tokens')
  const max_tokens = Math.min(want, maxOut), extra: Record<string, unknown> = {}
  for (const k of ['temperature', 'top_p', 'stop', 'tools', 'tool_choice', 'parallel_tool_calls', 'response_format', 'seed']) if (b[k] !== undefined) extra[k] = b[k]
  const bytes = new TextEncoder().encode(JSON.stringify([b.messages, extra])).length
  if (bytes > maxBytes) fail('too_long', 'The message is too long', 413)
  return { messages: b.messages, max_tokens, extra, est: Math.max(1_000, bytes + 64 + max_tokens) } // 1 token >= 1 byte
}

function providers(e: Env, m: Model) {
  const list: { url: string; key: string; model: string }[] = []
  if (e.UPSTREAM_API_KEY) list.push({ url: e.UPSTREAM_BASE_URL ?? 'https://api.vikey.ai/v1', key: e.UPSTREAM_API_KEY, model: m.upstream })
  if (e.FALLBACK_API_KEY && e.FALLBACK_BASE_URL) { const id = JSON.parse(e.FALLBACK_MODELS || '{}')[m.id]; if (id) list.push({ url: e.FALLBACK_BASE_URL, key: e.FALLBACK_API_KEY, model: id }) }
  return list
}
export interface Reply { live: boolean; res: Response }
/** Tries providers one by one. Without a key (outside mainnet) a test responder answers, marked live:false. */
export async function complete(e: Env, m: Model, a: Ask, stream: boolean): Promise<Reply> {
  const ps = providers(e, m)
  if (!ps.length) { if (isMainnet(e)) fail('ai_unavailable', 'AI is not configured yet', 503); return { live: false, res: mock(a, stream) } }
  for (const p of ps) for (let again = true; ;) {
    try {
      const res = await fetch(`${p.url}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${p.key}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({ ...a.extra, model: p.model, messages: a.messages, max_tokens: a.max_tokens, stream, ...(stream ? { stream_options: { include_usage: true } } : {}) }) })
      if (res.ok && res.body) return { live: true, res }
      console.warn('upstream', new URL(p.url).host, res.status) // status only, never message content
      await res.body?.cancel()
      // Briefly busy: retry once. These rejections are not billed.
      if (again && [429, 502, 503].includes(res.status)) { again = false; await new Promise((r) => setTimeout(r, 1_000)); continue }
      if (res.status === 402) console.error('VIKEY BALANCE EMPTY')
      if (res.status === 400) throw new AppError('ai_rejected', 'The model rejected this request', 400)
    } catch (err) { if (err instanceof AppError) throw err; console.warn('upstream', new URL(p.url).host, 'connection failed') }
    break
  }
  throw new AppError('ai_unavailable', 'AI is unavailable right now, try again', 503)
}
const guess = (chars: number) => Math.ceil(chars / 4)
export function usageOf(j: any, a: Ask): number {
  const u = j?.usage, t = u?.total_tokens ?? (u?.prompt_tokens ?? 0) + (u?.completion_tokens ?? 0)
  return t > 0 ? t : guess(JSON.stringify(a.messages).length) + guess(JSON.stringify(j?.choices ?? '').length)
}
/** Reads a copy of the stream to the end to count tokens. */
export async function usageOfStream(s: ReadableStream<Uint8Array>, a: Ask): Promise<number> {
  const rd = s.pipeThrough(new TextDecoderStream() as any).getReader() as ReadableStreamDefaultReader<string>
  let buf = '', usage: any, chars = 0
  const line = (l: string) => { if (!l.startsWith('data:') || l.includes('[DONE]')) return; try { const j = JSON.parse(l.slice(5)); if (j.usage) usage = j.usage; chars += JSON.stringify(j.choices?.[0]?.delta ?? '').length } catch { /* chunk is not JSON */ } }
  try { for (;;) { const { done, value } = await rd.read(); if (done) break; buf += value; const ls = buf.split('\n'); buf = ls.pop()!; ls.forEach(line) } } catch { /* cut off: use the estimate */ }
  line(buf)
  return usage ? usageOf({ usage }, a) : guess(JSON.stringify(a.messages).length) + guess(chars)
}
function mock(a: Ask, stream: boolean): Response {
  const last = a.messages.at(-1)?.content, said = typeof last === 'string' ? last : 'message'
  const content = `[TEST RESPONDER, not AI] Message received: ${said.slice(0, 80)}`
  const usage = { prompt_tokens: guess(JSON.stringify(a.messages).length), completion_tokens: guess(content.length), total_tokens: guess(JSON.stringify(a.messages).length) + guess(content.length) }
  const base = { id: 'test', created: Math.floor(Date.now() / 1000), model: 'test' }
  if (!stream) return Response.json({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage })
  const ev = [{ choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, { choices: [], usage }]
  return new Response(ev.map((x) => `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', ...x })}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
}
