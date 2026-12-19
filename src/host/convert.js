/**
 * Convert agent-authored Markdown and Mermaid into native Drawnix elements.
 *
 * The official Markdown converter is pure JavaScript. The Mermaid converter
 * relies on a browser DOM, so this module supplies a private JSDOM window and
 * text-measurement shims while it runs, then restores every global it touched.
 */
let mermaidQueue = Promise.resolve()
let domWindow
let domPatched = false

function estimateWidth(text, fontSize) {
  let width = 0
  for (const character of String(text || '')) {
    const code = character.codePointAt(0) || 0
    if (/\s/.test(character)) width += fontSize * 0.3
    else if (code >= 0x2e80) width += fontSize
    else width += fontSize * 0.56
  }
  return Math.max(fontSize, width)
}

async function ensureDom() {
  if (domWindow !== undefined) return domWindow
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    pretendToBeVisual: true,
    url: 'http://localhost/',
  })
  domWindow = dom.window
  return domWindow
}

function patchDom(window) {
  if (domPatched) return
  domPatched = true
  const widthOf = function () {
    const text = (this.textContent || '').trim()
    const lines = text.split('\n')
    // Mermaid uses these text boxes directly as node geometry, so leave room
    // for the glyphs and the shape's own horizontal padding.
    const width = Math.max(24, ...lines.map(line => estimateWidth(line, 16))) + 16
    return { width, height: Math.max(20, lines.length * 20) }
  }
  window.SVGElement.prototype.getBBox = function () {
    const { width, height } = widthOf.call(this)
    return { x: 0, y: 0, width, height }
  }
  window.SVGElement.prototype.getComputedTextLength = function () {
    return widthOf.call(this).width
  }
  const rect = function () {
    const { width, height } = widthOf.call(this)
    return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height, toJSON() {} }
  }
  window.SVGElement.prototype.getBoundingClientRect = rect
  window.HTMLElement.prototype.getBoundingClientRect = rect
  window.HTMLCanvasElement.prototype.getContext = function () {
    const context = {
      font: '',
      measureText(text) {
        const match = /(\d+(?:\.\d+)?)px/.exec(context.font)
        const fontSize = match ? Number(match[1]) : 16
        return { width: estimateWidth(text, fontSize) }
      },
    }
    return context
  }
}

async function withMermaidGlobals(run) {
  const window = await ensureDom()
  patchDom(window)
  const names = [
    'window', 'self', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement',
    'HTMLCanvasElement', 'getComputedStyle', 'DOMParser', 'XMLSerializer',
    'requestAnimationFrame', 'cancelAnimationFrame', 'Event', 'CustomEvent',
  ]
  const saved = new Map()
  for (const name of names) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    let value
    if (name === 'window' || name === 'self') value = window
    else if (name === 'getComputedStyle') value = window.getComputedStyle.bind(window)
    else if (name === 'requestAnimationFrame' || name === 'cancelAnimationFrame') {
      value = window[name] ? window[name].bind(window) : (() => 0)
    } else value = window[name]
    try {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
    } catch {
      // Node exposes a few globals as non-configurable; the converter only needs the DOM ones above.
    }
  }
  try {
    return await run()
  } finally {
    for (const name of names) {
      const descriptor = saved.get(name)
      try {
        if (descriptor === undefined) delete globalThis[name]
        else Object.defineProperty(globalThis, name, descriptor)
      } catch {
        // Restoring a read-only Node global is best-effort and must not mask the conversion result.
      }
    }
  }
}

/** Convert a Markdown outline to a single root mind-map element. */
export async function convertMarkdownToDrawnix(markdown) {
  const module = await import('@plait-board/markdown-to-drawnix')
  const mind = module.parseMarkdownToDrawnix(markdown)
  if (!mind || typeof mind !== 'object') throw new Error('Markdown did not produce a Drawnix mind map')
  mind.points = [[0, 0]]
  return {
    elements: [mind],
    viewport: { zoom: 1 },
    theme: { themeColorMode: 'default' },
  }
}

async function convertMermaidNow(source) {
  return withMermaidGlobals(async () => {
    const module = await import('@plait-board/mermaid-to-drawnix')
    const result = await module.parseMermaidToDrawnix(source)
    if (!result || !Array.isArray(result.elements)) {
      throw new Error('Mermaid did not produce Drawnix elements')
    }
    return {
      elements: result.elements,
      viewport: { zoom: 1 },
      theme: { themeColorMode: 'default' },
    }
  })
}

/** Serialize Mermaid conversions because the underlying renderer uses the DOM globals. */
export function convertMermaidToDrawnix(source) {
  const next = mermaidQueue.then(() => convertMermaidNow(source))
  mermaidQueue = next.catch(() => {})
  return next
}
