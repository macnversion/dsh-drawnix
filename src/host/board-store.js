/**
 * Workspace-backed storage for Drawnix boards.
 *
 * Every board is a regular Drawnix-compatible `.drawnix` JSON document under
 * `<workspace>/.dsh/drawnix/`. The same functions back the Host tool and the
 * authenticated HTTP bridge used by the board tab, so both callers read and
 * write exactly the same data.
 */
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

export const BOARD_DIR_RELATIVE = '.dsh/drawnix'
export const DEFAULT_BOARD_ID = 'main'
export const DRAWNIX_VERSION = 1
const BOARD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const THEME_MODES = new Set(['default', 'colorful', 'soft', 'retro', 'dark', 'starry'])
const MAX_BOARD_BYTES = 10 * 1024 * 1024

/** A typed error the Host route can translate into an HTTP status. */
export class BoardStoreError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.name = 'BoardStoreError'
    this.code = code
    Object.assign(this, extra)
  }
}

/** Normalize and validate a board id; an omitted id means the default board. */
export function normalizeBoardId(value, fallback = DEFAULT_BOARD_ID) {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string') throw new BoardStoreError('INVALID_BOARD_ID', 'board must be a string')
  const id = value.trim().toLowerCase()
  if (!BOARD_ID_PATTERN.test(id)) {
    throw new BoardStoreError(
      'INVALID_BOARD_ID',
      'board must be 1-64 letters, digits, hyphens, or underscores, starting with a letter or digit',
    )
  }
  return id
}

/** Return the absolute board directory for a workspace. */
export function boardDirectory(cwd) {
  return path.resolve(cwd, BOARD_DIR_RELATIVE)
}

/** Resolve a board file while refusing any path that escapes the board directory. */
export function boardFilePath(cwd, boardId) {
  const id = normalizeBoardId(boardId)
  const root = boardDirectory(cwd)
  const target = path.resolve(root, `${id}.drawnix`)
  const relative = path.relative(root, target)
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new BoardStoreError('INVALID_BOARD_ID', 'board path escapes the board directory')
  }
  return target
}

/** The public, relative location shown to people and the model. */
export function boardRelativePath(boardId) {
  return `${BOARD_DIR_RELATIVE}/${normalizeBoardId(boardId)}.drawnix`
}

function revOf(text) {
  return createHash('sha1').update(text).digest('hex').slice(0, 16)
}

function displayName(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : ''
  return (text || fallback || 'Untitled board').slice(0, 120)
}

/**
 * Accept either a Drawnix export (`type/version/elements/...`) or the smaller
 * `{ elements, viewport, theme }` shape used by the editor's change callback.
 * Extra top-level fields from future Drawnix versions are deliberately dropped.
 */
export function normalizeBoardData(input, options = {}) {
  const source = input && typeof input === 'object' && input.data && Array.isArray(input.data.elements)
    ? input.data
    : input
  if (!source || typeof source !== 'object' || !Array.isArray(source.elements)) {
    throw new BoardStoreError('INVALID_BOARD', 'a Drawnix board must contain an elements array')
  }
  if (source.elements.length > 20000) {
    throw new BoardStoreError('BOARD_TOO_LARGE', 'a Drawnix board may contain at most 20,000 elements')
  }
  const viewport = source.viewport && typeof source.viewport === 'object'
    && Number.isFinite(Number(source.viewport.zoom)) && Number(source.viewport.zoom) > 0
    ? { ...source.viewport, zoom: Number(source.viewport.zoom) }
    : { zoom: 1 }
  const themeMode = source.theme && typeof source.theme === 'object' && THEME_MODES.has(source.theme.themeColorMode)
    ? source.theme.themeColorMode
    : 'default'
  const name = displayName(
    options.name !== undefined ? options.name : source.name,
    options.fallbackName || options.fallbackId || 'Untitled board',
  )
  return {
    type: 'drawnix',
    version: DRAWNIX_VERSION,
    source: 'dsh-drawnix',
    name,
    elements: source.elements,
    viewport,
    theme: { themeColorMode: themeMode },
  }
}

function metaOf(record) {
  return {
    id: record.id,
    name: record.name,
    rev: record.rev,
    updatedAt: record.updatedAt,
    elementCount: record.elementCount,
    size: record.size,
    path: boardRelativePath(record.id),
  }
}

export function boardMeta(record) {
  return metaOf(record)
}

/** Read one board. Missing files become BOARD_NOT_FOUND; malformed files become INVALID_BOARD_FILE. */
export async function readBoard(cwd, boardId = DEFAULT_BOARD_ID) {
  const id = normalizeBoardId(boardId)
  const target = boardFilePath(cwd, id)
  let text
  let stat
  try {
    ;[text, stat] = await Promise.all([fs.readFile(target, 'utf8'), fs.stat(target)])
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new BoardStoreError('BOARD_NOT_FOUND', `board "${id}" does not exist`)
    }
    throw error
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new BoardStoreError('INVALID_BOARD_FILE', `board "${id}" is not valid JSON`)
  }
  const data = normalizeBoardData(parsed, { fallbackName: id, fallbackId: id })
  return {
    id,
    name: data.name,
    rev: revOf(text),
    updatedAt: stat.mtime.toISOString(),
    elementCount: data.elements.length,
    size: Buffer.byteLength(text, 'utf8'),
    data,
  }
}

/** List every readable `.drawnix` board in a workspace, newest first. */
export async function listBoards(cwd) {
  const root = boardDirectory(cwd)
  let entries
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  const records = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.drawnix')) continue
    const id = entry.name.slice(0, -'.drawnix'.length)
    if (!BOARD_ID_PATTERN.test(id)) continue
    try {
      records.push(await readBoard(cwd, id))
    } catch {
      // A malformed or concurrently removed file must not hide the other boards.
    }
  }
  records.sort((left, right) => {
    if (left.id === DEFAULT_BOARD_ID && right.id !== DEFAULT_BOARD_ID) return -1
    if (right.id === DEFAULT_BOARD_ID && left.id !== DEFAULT_BOARD_ID) return 1
    return Date.parse(right.updatedAt) - Date.parse(left.updatedAt) || left.id.localeCompare(right.id)
  })
  return records.map(metaOf)
}

async function writeAtomically(target, text) {
  if (Buffer.byteLength(text, 'utf8') > MAX_BOARD_BYTES) {
    throw new BoardStoreError('BOARD_TOO_LARGE', 'a Drawnix board may be at most 10 MiB')
  }
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  await fs.writeFile(temporary, text, 'utf8')
  try {
    await fs.rename(temporary, target)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * Create or replace one board.
 *
 * `expectedRev` is the optimistic-concurrency guard used by the UI. The Agent
 * tool omits it and therefore replaces the board unconditionally.
 */
export async function writeBoard(cwd, boardId, input, options = {}) {
  const id = normalizeBoardId(boardId)
  const target = boardFilePath(cwd, id)
  let before = null
  try {
    before = await readBoard(cwd, id)
  } catch (error) {
    if (!error || error.code !== 'BOARD_NOT_FOUND') throw error
  }
  if (options.expectedRev !== undefined) {
    if (before === null || before.rev !== options.expectedRev) {
      throw new BoardStoreError(
        'BOARD_CONFLICT',
        `board "${id}" changed since it was loaded`,
        { currentRev: before ? before.rev : null },
      )
    }
  }
  const data = normalizeBoardData(input, {
    name: options.name !== undefined ? options.name : before ? before.name : undefined,
    fallbackName: id,
    fallbackId: id,
  })
  const text = `${JSON.stringify(data, null, 2)}\n`
  await writeAtomically(target, text)
  return readBoard(cwd, id)
}

/** Create an empty board. Existing boards are never overwritten by this operation. */
export async function createBoard(cwd, boardId, name) {
  const id = normalizeBoardId(boardId)
  let exists = false
  try {
    await fs.access(boardFilePath(cwd, id))
    exists = true
  } catch {
    exists = false
  }
  if (exists) {
    throw new BoardStoreError('BOARD_EXISTS', `board "${id}" already exists`)
  }
  const data = normalizeBoardData(
    { elements: [], viewport: { zoom: 1 }, theme: { themeColorMode: 'default' } },
    { name: displayName(name, id), fallbackName: id, fallbackId: id },
  )
  await writeAtomically(boardFilePath(cwd, id), `${JSON.stringify(data, null, 2)}\n`)
  return readBoard(cwd, id)
}

/** Delete one board file. */
export async function deleteBoard(cwd, boardId) {
  const id = normalizeBoardId(boardId)
  try {
    await fs.unlink(boardFilePath(cwd, id))
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new BoardStoreError('BOARD_NOT_FOUND', `board "${id}" does not exist`)
    }
    throw error
  }
  return { id }
}

function textOfNode(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOfNode).filter(Boolean).join(' ')
  if (typeof node !== 'object') return ''
  if (typeof node.text === 'string') return node.text
  if (Array.isArray(node.children)) {
    const separator = node.type === 'paragraph' ? '' : ' '
    return node.children.map(textOfNode).filter(Boolean).join(separator)
  }
  return ''
}

function mindmapMarkdown(root) {
  const lines = []
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object') return
    const text = textOfNode(node.data && node.data.topic).trim() || '(untitled)'
    lines.push(depth === 0 ? `# ${text}` : `${'  '.repeat(depth - 1)}- ${text}`)
    for (const child of Array.isArray(node.children) ? node.children : []) visit(child, depth + 1)
  }
  visit(root, 0)
  return lines.join('\n')
}

function arrowLabel(element) {
  if (!Array.isArray(element.texts)) return ''
  return element.texts.map(entry => textOfNode(entry && entry.text).trim()).filter(Boolean).join(' ')
}

/**
 * Produce a compact, model-friendly description of a board without its raw
 * native element tree. `read` with `detail: "full"` returns the native JSON.
 */
export function summarizeBoard(record) {
  const elements = record.data.elements
  const kinds = {}
  const texts = []
  const seen = new Set()
  const connections = []
  let outline
  const addText = value => {
    const text = textOfNode(value).replace(/\s+/g, ' ').trim()
    if (text && !seen.has(text) && texts.length < 120) {
      seen.add(text)
      texts.push(text.slice(0, 300))
    }
  }
  for (const element of elements) {
    if (!element || typeof element !== 'object') continue
    const type = typeof element.type === 'string' ? element.type : 'unknown'
    kinds[type] = (kinds[type] || 0) + 1
    if (type === 'mindmap' && outline === undefined) outline = mindmapMarkdown(element)
    addText(element.data && element.data.topic)
    addText(element.text)
    if (Array.isArray(element.texts)) {
      for (const entry of element.texts) addText(entry && entry.text)
    }
    if (type === 'arrow-line' || type === 'arrow') {
      connections.push({
        id: element.id || null,
        from: element.source && element.source.boundId || null,
        to: element.target && element.target.boundId || null,
        label: arrowLabel(element),
      })
    }
  }
  return {
    elementCount: record.elementCount,
    kinds,
    texts,
    textsTruncated: texts.length >= 120,
    connections: connections.slice(0, 80),
    connectionsTruncated: connections.length > 80,
    ...outline !== undefined ? { mindmapMarkdown: outline } : {},
  }
}
