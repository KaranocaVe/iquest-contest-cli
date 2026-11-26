import { StringDecoder } from 'node:string_decoder'
import { Transform } from 'node:stream'
import { createContext, createElement as h, useContext, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { Box, measureElement } from 'ink'

const enable = '\x1b[?1000h\x1b[?1006h'
const disable = '\x1b[?1006l\x1b[?1000l'
const pasteStart = '\x1b[200~'
const pasteEnd = '\x1b[201~'
const report = /^\x1b\[<(\d{1,3});(\d{1,5});(\d{1,5})([Mm])/
const partialReport = /^\x1b\[<\d{0,3}(?:;\d{0,5}){0,2}$/

export const Mouse = createContext(null)
export const MouseScope = createContext({ enabled: true })

function hitDepth(node, x, y) {
  let depth = 0
  for (let box = node; box; box = box.parentNode) {
    if (box.isHidden || box.style.display === 'none') return 0
    if (box === node || box.style.overflow === 'hidden') {
      // Full-screen layout starts at viewport (0, 0), with no Static content.
      const rect = measureElement(box)
      if (x < rect.x || x >= rect.x + rect.width || y < rect.y || y >= rect.y + rect.height) return 0
    }
    depth++
  }
  return depth
}

export function mouseInput(stdin, stdout) {
  const targets = new Set()
  const decoder = new StringDecoder('utf8')
  let pending = ''
  let paste = false
  let flush
  let raw = false
  let pressed

  function dispatch([, flag, column, row, kind]) {
    const code = Number(flag)
    const wheel = kind === 'M' && (code & 0b11000000) === 64
    if (!wheel && code !== 0) return
    const action = wheel ? 'scroll' : 'click'
    const x = Number(column) - 1
    const y = Number(row) - 1
    let target
    let depth = 0
    for (const entry of targets) {
      if (!entry[action] || !entry.element.current) continue
      const hit = hitDepth(entry.element.current, x, y)
      if (hit > depth) {
        depth = hit
        target = entry
      }
    }
    if (wheel) {
      if (!target) return
      const direction = code & 1 ? 1 : -1
      const horizontal = Boolean(code & 6)
      target.focus?.()
      target.scroll({ x: horizontal ? direction : 0, y: horizontal ? 0 : direction })
    } else if (kind === 'M') {
      pressed = target?.element.current
    } else {
      const clicked = target && pressed === target.element.current
      pressed = undefined
      if (clicked) {
        const area = measureElement(target.element.current)
        target.focus?.()
        target.click({ x: x - area.x, y: y - area.y })
      }
    }
  }

  const input = new Transform({
    transform(chunk, _, done) {
      clearTimeout(flush)
      let text = pending + decoder.write(chunk)
      pending = ''
      while (text) {
        const index = text.indexOf('\x1b')
        if (index < 0) { this.push(text); break }
        if (index > 0) { this.push(text.slice(0, index)); text = text.slice(index) }
        const marker = paste ? pasteEnd : pasteStart
        const match = paste ? null : report.exec(text)
        if (text.startsWith(marker)) {
          this.push(marker)
          text = text.slice(marker.length)
          paste = !paste
        } else if (match) {
          dispatch(match)
          text = text.slice(match[0].length)
        } else if (marker.startsWith(text) || (!paste && partialReport.test(text))) {
          pending = text
          // A literal Escape key shares the first byte of a mouse report.
          if (!paste && text.length < 3) flush = setTimeout(() => { this.push(pending); pending = '' }, 15)
          break
        } else {
          this.push(text[0])
          text = text.slice(1)
        }
      }
      done()
    },
  })

  Object.assign(input, {
    isTTY: true,
    ref: () => stdin.ref?.(),
    unref: () => stdin.unref?.(),
    setRawMode(active) {
      if (raw === active) return
      raw = active
      stdin.setRawMode(active)
      if (active) {
        stdin.pipe(input, { end: false })
        stdout.write(enable)
      } else {
        stdout.write(disable)
        stdin.unpipe(input)
        stdin.pause()
        clearTimeout(flush)
        pending = ''
        pressed = undefined
        paste = false
      }
    },
  })

  return {
    input,
    add(target) { targets.add(target); return () => targets.delete(target) },
    close() { input.setRawMode(false); input.destroy() },
  }
}

export function HitBox({ onClick, onScroll, children, ...props }) {
  const mouse = useContext(Mouse)
  const { enabled, focus } = useContext(MouseScope)
  const element = useRef(null)
  const canClick = Boolean(onClick)
  const canScroll = Boolean(onScroll)
  const click = useEffectEvent(event => onClick(event))
  const scroll = useEffectEvent(event => onScroll(event))
  const activate = useEffectEvent(() => focus?.())
  useLayoutEffect(() => {
    if (mouse && enabled && (canClick || canScroll)) {
      return mouse.add({ element, focus: activate, click: canClick && click, scroll: canScroll && scroll })
    }
  }, [mouse, enabled, canClick, canScroll])
  return h(Box, { ...props, ref: element }, children)
}
