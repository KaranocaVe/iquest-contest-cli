import assert from 'node:assert/strict'
import test from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import stringWidth from 'string-width'
import { markdownLines } from '../src/tui/markdown.js'

const statement = [
  '# Normalization',
  '',
  'See [reference][ref] for **mean** and *variance*.',
  '',
  '> The input uses row-major order.',
  '',
  '1. Scan the input.',
  '   - Keep the dimensions.',
  '',
  '~~~cpp',
  '  float sum = x < 2 ? 0 : x;',
  '  // **literal Markdown** &lt;',
  '~~~',
  '',
  '| Shape | Detail |',
  '| :---- | -----: |',
  '| Matrix | fits a narrow column |',
  '',
  'Compute the output:',
  '$$',
  String.raw`y = \frac{x_i}{\sqrt{x^2 + \epsilon}}`,
  '$$',
  String.raw`Input $S_2$ and \(\alpha\) by row.`,
  '',
  '[ref]: https://example.org/reference',
].join('\n')

test('renders GFM blocks and KaTeX math within the available terminal width', () => {
  const rendered = markdownLines(statement, 30)
  assert.match(rendered.join('\n'), /\x1b\]8;;https:\/\/example.org\/reference\x1b\\/)
  const display = rendered.map(stripVTControlCharacters)
  const text = display.join('\n')
  assert.ok(display.every(line => stringWidth(line) <= 30), text)
  assert.match(text, /^Normalization\n/)
  assert.match(text, /See reference for mean and/)
  assert.match(text, /│ The input uses row-major/)
  assert.match(text, /1\. Scan the input\.\n   • Keep the dimensions\./)
  assert.match(text, /│   float sum = x < 2/)
  assert.match(text, /\*\*literal Markdown\*\* \n│ &lt;/)
  assert.match(text, /Shape +│ +Detail/)
  assert.match(text, /Matrix +│ +fits a narrow column/)
  assert.match(text, /y = \(xᵢ\)\/\(√\(x² \+ ϵ\)\)/)
  assert.match(text, /Input S₂ and α by row\./)
  assert.doesNotMatch(text, /\$\$|\\frac|~~~|\*\*mean\*\*|\[ref\]:/)
})

test('keeps formula-like code literal and filters terminal controls from remote Markdown', () => {
  const rendered = markdownLines('&#x1b;[2J\n\n`$x_i$`\n\n' + String.raw`$\invalidMacro{x}$` + '\n\n[Bad URL](javascript:alert%281%29)', 28).join('\n')
  assert.doesNotMatch(rendered, /\x1b\[2J|\x1b\]8;;javascript:/)
  const display = stripVTControlCharacters(rendered)
  assert.match(display, /\$x_i\$/)
  assert.match(display, /invalidMacro/)
})
