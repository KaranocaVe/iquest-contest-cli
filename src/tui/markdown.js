import { stripVTControlCharacters } from 'node:util'
import { DOMParser } from '@xmldom/xmldom'
import chalk from 'chalk'
import { decodeHTML } from 'entities'
import katex from 'katex'
import { Marked } from 'marked'
import stringWidth from 'string-width'
import wrapAnsi from 'wrap-ansi'
import { ORIGIN } from '../api.js'

const displayMath = /(?:^|\n) {0,3}(?:\$\$[ \t]*\n([\s\S]+?)\n[ \t]*\$\$|\\\[[ \t]*\n([\s\S]+?)\n[ \t]*\\\])[ \t]*(?:\n|$)/
const inlineMath = /^(?:([$]{1,2})(?![\s$])((?:\\.|[^$\\\n])+?)(?<!\s)\1(?![$\d])|\\\(((?:\\(?!\)).|[^\\\n])+?)\\\)|\\\[((?:\\(?!\]).|[^\\\n])+?)\\\])/
const markdown = new Marked({ gfm: true }).use({
  extensions: [
    {
      name: 'displayMath', level: 'block',
      start(source) {
        const match = displayMath.exec(source)
        return match ? match.index + Number(match[0].startsWith('\n')) : undefined
      },
      tokenizer(source) {
        const match = displayMath.exec(source)
        if (match?.index === 0) return { type: 'displayMath', raw: match[0], text: match[1] ?? match[2] }
      },
    },
    {
      name: 'inlineMath', level: 'inline',
      start: source => source.search(/\$|\\[([]/),
      tokenizer(source) {
        const match = inlineMath.exec(source)
        if (match) return { type: 'inlineMath', raw: match[0], text: match[2] ?? match[3] ?? match[4] }
      },
    },
  ],
})

export function terminalText(value) {
  return stripVTControlCharacters(String(value ?? '')).replaceAll('\r\n', '\n')
    .replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/g, character => character === '\t' ? '  ' : '')
}

const superscripts = '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁱⁿ'
const superInput = '0123456789+-=()in'
const subscripts = '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ'
const subInput = '0123456789+-=()aehijklmnoprstuvx'
function script(text, upper) {
  const alphabet = upper ? superInput : subInput
  const glyphs = upper ? superscripts : subscripts
  if ([...text].every(character => alphabet.includes(character))) {
    return [...text].map(character => glyphs[alphabet.indexOf(character)]).join('')
  }
  return (upper ? '^' : '_') + '(' + text + ')'
}

function mathText(node) {
  if (node.nodeType === 3) return node.data
  if (node.localName === 'annotation') return ''
  const children = Array.from(node.childNodes, mathText)
  const [first = '', second = '', third = ''] = children
  switch (node.localName) {
    case 'msub':
    case 'munder': return first + script(second, false)
    case 'msup':
    case 'mover': return first + script(second, true)
    case 'msubsup':
    case 'munderover': return first + script(second, false) + script(third, true)
    case 'mfrac': return '(' + first + ')/(' + second + ')'
    case 'msqrt': return '√(' + children.join('') + ')'
    case 'mroot': return script(second, true) + '√(' + first + ')'
    case 'mspace': return ' '
    case 'mo': return /^(?:[=≈≠≤≥<>+−±×∓÷⋅]|→|∈)$/.test(first) ? ' ' + first + ' ' : first
    case 'mtable': return '[' + children.join(' ; ') + ']'
    case 'mtr': return children.join(', ')
    default: return children.join('')
  }
}

function formula(source, displayMode = false) {
  if (source.length > 4000) return terminalText(source)
  try {
    const markup = katex.renderToString(source, {
      output: 'mathml', displayMode, trust: false, strict: 'ignore', maxExpand: 300, maxSize: 20,
    })
    const doc = new DOMParser().parseFromString(markup, 'application/xml')
    return terminalText(mathText(doc.documentElement)).replace(/[\t \u00a0]+/g, ' ').trim()
  } catch {
    return terminalText(source)
  }
}

const plain = text => terminalText(decodeHTML(text ?? ''))
const wrap = (value, width) => wrapAnsi(value, width, { hard: true, trim: false }).split('\n')

function hyperlink(label, href) {
  try {
    const url = new URL(plain(href), ORIGIN + '/contests/')
    if (['https:', 'http:', 'mailto:'].includes(url.protocol)) {
      return '\x1b]8;;' + url.href + '\x1b\\' + label + '\x1b]8;;\x1b\\'
    }
  } catch {
    // A malformed target still has a readable label.
  }
  return label
}

function inline(tokens) {
  return tokens.map(token => {
    const text = () => token.tokens ? inline(token.tokens) : plain(token.text)
    switch (token.type) {
      case 'strong': return chalk.bold(text())
      case 'em': return chalk.italic(text())
      case 'del': return chalk.strikethrough(text())
      case 'codespan': return chalk.yellow(terminalText(token.text))
      case 'inlineMath': return chalk.cyan(formula(token.text, token.raw.startsWith('$$')))
      case 'link': return hyperlink(chalk.cyan.underline(text()), token.href)
      case 'image': return hyperlink(chalk.dim('[Image: ' + text() + ']'), token.href)
      case 'br': return '\n'
      case 'html': return /^<br\s*\/?>$/i.test(token.text) ? '\n' : ''
      default: return text().replaceAll('\n', ' ')
    }
  }).join('')
}

function table(token, width) {
  const header = token.header.map(cell => inline(cell.tokens))
  const rows = token.rows.map(row => row.map(cell => inline(cell.tokens)))
  const columns = header.length
  if (width < columns * 5 - 3) {
    if (!rows.length) return header.flatMap(cell => wrap(chalk.bold(cell), width))
    return rows.flatMap((row, index) => [
      ...(index > 0 ? [''] : []),
      ...row.flatMap((cell, column) => wrap(chalk.bold(header[column]) + ': ' + cell, width)),
    ])
  }

  const all = [header, ...rows]
  const ideal = header.map((_, column) => Math.max(2, ...all.map(row => stringWidth(row[column]))))
  const sizes = header.map(() => 2)
  for (let remaining = width - (columns * 5 - 3); remaining > 0; remaining--) {
    let longest = 0
    for (let i = 1; i < columns; i++) {
      if (ideal[i] - sizes[i] > ideal[longest] - sizes[longest]) longest = i
    }
    if (ideal[longest] <= sizes[longest]) break
    sizes[longest]++
  }

  function formatRow(row, isHeader) {
    const cells = row.map((cell, index) => wrap(cell, sizes[index]))
    return Array.from({ length: Math.max(...cells.map(cell => cell.length)) }, (_, i) =>
      cells.map((cell, column) => {
        const value = cell[i] ?? ''
        const gap = Math.max(0, sizes[column] - stringWidth(value))
        const left = token.align[column] === 'right' ? gap : token.align[column] === 'center' ? Math.floor(gap / 2) : 0
        return ' '.repeat(left) + (isHeader ? chalk.bold(value) : value) + ' '.repeat(gap - left)
      }).join(chalk.dim(' │ ')))
  }

  return [
    ...formatRow(header, true),
    chalk.dim(sizes.map(size => '─'.repeat(size)).join('─┼─')),
    ...rows.flatMap(row => formatRow(row, false)),
  ]
}

function blocks(tokens, width, tight = false) {
  const result = []
  for (const token of tokens) {
    let lines
    switch (token.type) {
      case 'space':
      case 'def': continue
      case 'heading': lines = wrap(chalk.bold.cyan(inline(token.tokens)), width); break
      case 'displayMath': lines = wrap(chalk.cyan(formula(token.text, true)), width); break
      case 'paragraph':
      case 'text': lines = wrap(token.tokens ? inline(token.tokens) : plain(token.text), width); break
      case 'code': {
        const title = token.lang ? [chalk.dim('  ' + terminalText(token.lang.split(/\s+/)[0]))] : []
        lines = [...title, ...terminalText(token.text).split('\n').flatMap(text =>
          wrap(chalk.yellow(text), Math.max(4, width - 2)).map(row => chalk.dim('│ ') + row))]
        break
      }
      case 'blockquote':
        lines = blocks(token.tokens, Math.max(4, width - 2)).map(row => chalk.dim('│ ') + row)
        break
      case 'list':
        lines = token.items.flatMap((item, index) => {
          const marker = token.ordered ? (token.start + index) + '. ' : '• '
          const check = item.task ? (item.checked ? '[x] ' : '[ ] ') : ''
          const prefix = marker + check
          const indent = ' '.repeat(prefix.length)
          const body = blocks(item.tokens.filter(child => child.type !== 'checkbox'), Math.max(4, width - prefix.length), !token.loose)
          return (body.length ? body : ['']).map((line, i) => (i === 0 ? prefix : indent) + line)
        })
        break
      case 'table': lines = table(token, width); break
      case 'hr': lines = [chalk.dim('─'.repeat(width))]; break
      case 'html': lines = wrap(plain(token.text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')), width); break
      default: lines = wrap(plain(token.text ?? token.raw), width)
    }
    if (!lines.some(line => line.trim())) continue
    if (result.length && !tight) result.push('')
    result.push(...lines)
  }
  return result
}

export function markdownLines(source, width) {
  return blocks(markdown.lexer(terminalText(source)), Math.max(8, width))
}
