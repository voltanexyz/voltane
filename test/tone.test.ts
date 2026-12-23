import assert from 'node:assert/strict'
import { test } from 'node:test'
import { plain } from '../src/tone.ts'
const eq = (a: string, b: string) => assert.equal(plain(a), b)
test('chat replies lose Markdown marks', () => {
  eq('## Title ##\n\n**Bold** and *soft* and __strong__.\n\n---\n\n* one\n- two', 'Title\n\nBold and soft and strong.\n\n• one\n• two')
  eq('***Both*** marks, [docs](https://a.co/x)', 'Both marks, docs (https://a.co/x)')
  eq('| A | B |\n|---|---|\n| 1 | 2 |', 'A, B\n1, 2')
  eq('1. **First:** do it\n2. Next', '1. First: do it\n2. Next')
})
test('chat replies keep meaningful symbols and code', () => {
  for (const s of ['2 * 3 * 4 = 24', 'C# and F# are fine', '#coffee #morning', 'snake_case_name', '-5 degrees', '5 ** 2 ** 1']) eq(s, s)
  eq('Use `a * b * c` or `**kw`', 'Use a * b * c or **kw')
  eq('Run:\n```py\n# note\nx = 2 ** 3\n```\n**Done**', 'Run:\n```py\n# note\nx = 2 ** 3\n```\nDone')
})
