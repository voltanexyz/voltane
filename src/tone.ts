/** Chat replies only. The Loop API returns model output untouched, because agents may rely on its formatting. */
export const TONE = { role: 'system', content: 'Write like a knowledgeable person in a chat: natural, direct, in the language of the user. Answer first, with no greeting, no restating of the question, no closing offer. Keep it to a few short paragraphs unless asked for more. Use plain text only: no Markdown, headings, bold, tables, or emoji. Use a list only for real steps or items. Put code in triple backticks.' }

const prose = (s: string) => s
  .replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, '') // rules
  .replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+(?:[ \t]*:?-{3,}:?)?[ \t]*(?:\n|$)/gm, '') // table dividers
  .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, r: string) => r.split('|').map((c) => c.trim()).filter(Boolean).join(', '))
  .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm, '$1')
  .replace(/^[ \t]*>[ \t]?/gm, '')
  .replace(/^([ \t]*)[*+-][ \t]+/gm, '$1• ')
  .replace(/!?\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, (_, t: string, u: string) => (t === u ? u : `${t} (${u})`))
  .replace(/\*{2,3}(?=\S)([^\n]+?)(?<=\S)\*{2,3}/g, '$1')
  .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=\S)\*(?![\w*])/g, '$1')
  .replace(/(?<!\w)__(?=\S)([^\n]+?)(?<=\S)__(?!\w)/g, '$1')

/** Removes Markdown marks from a reply. Fenced code stays as it is, inline code only loses its backticks. */
export const plain = (s: string) => s.split(/(```[\s\S]*?(?:```|$))/).map((part, i) => {
  if (i % 2) return part
  const code: string[] = [], t = prose(part.replace(/\u0001/g, '').replace(/`([^`\n]+)`/g, (_, c: string) => `\u0001${code.push(c) - 1}\u0001`))
  return t.replace(/\u0001(\d+)\u0001/g, (_, n: string) => code[Number(n)] ?? '').replace(/\n{3,}/g, '\n\n')
}).join('').trim()
