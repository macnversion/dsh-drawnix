/**
 * Host half: one workspace-backed Agent tool and one authenticated HTTP bridge
 * for the Drawnix tab. Both call the shared board-store functions, and one
 * WebSocket pushes every change to the open tab the moment it lands.
 */
import { WebSocketServer } from 'ws'
import { readFile } from 'node:fs/promises'
import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BoardStoreError,
  BOARD_DIR_RELATIVE,
  DEFAULT_BOARD_ID,
  boardFilePath,
  boardMeta,
  createBoard,
  deleteBoard,
  listBoards,
  normalizeBoardData,
  normalizeBoardId,
  readBoard,
  summarizeBoard,
  writeBoard,
} from './board-store.js'
import { convertMarkdownToDrawnix, convertMermaidToDrawnix } from './convert.js'

export const inject = ['tools', 'sessions', 'workingDirectory', 'connection', 'webServer', 'skills']

const TOOL_NAME = 'drawnix_board'
const API_PATH = '/api/dsh-drawnix'
// Long-polling ceiling. Below typical proxy idle timeouts, long enough that a
// quiet board costs one request per half minute rather than one per second.
const WS_PATH = '/dsh-drawnix/ws'
// Board files are small; a frame only ever carries ids and revisions.
const WS_MAX_PAYLOAD = 16 * 1024
const SKILL_NAME = 'drawnix'
const SKILL_FILE = fileURLToPath(new URL('../../assets/drawnix/SKILL.md', import.meta.url))

/**
 * Register the `drawnix` skill: the detailed authoring guide the model loads on
 * demand. The tool description stays short on purpose; this file holds the
 * formats, examples and the rules that keep the user's board intact.
 * Registered through ctx.effect so the provider leaves with the plugin.
 */
function registerSkill(ctx) {
  const directory = fileURLToPath(new URL('../../assets/drawnix/', import.meta.url)).split(sep).join('/')
  ctx.effect(() => ctx.skills.registerProvider(() => {
    let cached = null
    const read = async signal => {
      if (cached) return cached
      const raw = await readFile(SKILL_FILE, { encoding: 'utf8', signal })
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
      const description = frontmatter?.[1]?.match(/^description:[ \t]*(.+)$/m)?.[1]?.trim()
      if (!frontmatter || !description) throw new Error('dsh-drawnix: SKILL.md has no description')
      cached = { description, content: raw.slice(frontmatter[0].length).trim() }
      return cached
    }
    const summary = {
      name: SKILL_NAME,
      invocation: { modelInvocable: true, userInvocable: true },
      provider: 'dsh-drawnix',
      source: 'runtime',
      resourceBase: { kind: 'directory', path: directory },
    }
    return {
      name: 'dsh-drawnix',
      async list(options) {
        try {
          const { description } = await read(options.signal)
          return { candidates: [{ ...summary, description, rank: 0, locator: SKILL_FILE }], complete: true }
        } catch (error) {
          if (options.signal?.aborted) throw error
          ctx.logger.warn(`dsh-drawnix: skill unavailable: ${String(error)}`)
          return { candidates: [], complete: false }
        }
      },
      async get(_candidate, options) {
        try {
          const { description, content } = await read(options.signal)
          return { ...summary, description, content }
        } catch (error) {
          if (options.signal?.aborted) throw error
          ctx.logger.warn(`dsh-drawnix: skill unavailable: ${String(error)}`)
          return undefined
        }
      },
    }
  }), 'dsh-drawnix: drawnix skill')
}

const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'read', 'write', 'delete'],
      description: 'list boards; read one board; write (create or replace) one board; delete one board.',
    },
    board: {
      type: 'string',
      description: 'Board id (letters, digits, hyphens, underscores). Defaults to "main". Use a new id for a new topic rather than overwriting an existing board.',
    },
    name: {
      type: 'string',
      description: 'Human-readable board name shown in the tab. Omit to keep an existing board name.',
    },
    format: {
      type: 'string',
      enum: ['drawnix', 'markdown', 'mermaid'],
      description: 'markdown: outline → mind map (default choice for plans, notes, breakdowns). mermaid: flowchart/sequence/class diagram. drawnix: native JSON for pixel-level control or edits to an existing board.',
    },
    content: {
      type: 'string',
      description: 'Required for write. The Markdown outline, Mermaid definition, or native JSON text for the chosen format.',
    },
    detail: {
      type: 'string',
      enum: ['summary', 'full'],
      description: 'summary (default): labels, element kinds, connections and a mind-map outline — enough to understand or discuss a board. full: adds the native elements, needed before a drawnix-format edit.',
    },
  },
  required: ['action'],
}

const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean' },
    action: { type: 'string' },
    boardDir: { type: 'string' },
    boards: { type: 'array' },
    board: { type: 'object', additionalProperties: true },
    message: { type: 'string' },
  },
  required: ['ok', 'action'],
}

function cwdForAgent(ctx, exec) {
  const session = exec && exec.agent && exec.agent.session
  if (!session) throw new Error('drawnix_board requires an active Session')
  return ctx.workingDirectory.get(session)
}

function parseJsonContent(content) {
  try {
    return JSON.parse(content)
  } catch (error) {
    throw new Error(`content is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function convertContent(format, content) {
  if (typeof content !== 'string' || content.trim() === '') {
    throw new Error('write requires non-empty content')
  }
  if (format === 'markdown') return convertMarkdownToDrawnix(content)
  if (format === 'mermaid') return convertMermaidToDrawnix(content)
  const parsed = parseJsonContent(content)
  const candidate = parsed && typeof parsed === 'object' && parsed.data && Array.isArray(parsed.data.elements)
    ? parsed.data
    : parsed
  if (!candidate || typeof candidate !== 'object' || !Array.isArray(candidate.elements)) {
    throw new Error('native Drawnix JSON must contain an elements array')
  }
  return candidate
}

function success(action, extra = {}) {
  return { ok: true, action, ...extra }
}

function buildTool(ctx) {
  return {
    name: TOOL_NAME,
    host: 'independent',
    description:
      'Read, create, replace, or delete Drawnix whiteboards the user sees live in the DSH right sidebar. '
      + 'write replaces the whole board and appears on screen instantly. '
      + 'Load the "drawnix" skill for the authoring formats, examples, and when to use each.',
    parameters: TOOL_PARAMETERS,
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (!args || typeof args !== 'object') throw new Error('invalid arguments')
      const action = args.action
      const cwd = cwdForAgent(ctx, exec)
      if (action === 'list') {
        const boards = await listBoards(cwd)
        return success('list', { boardDir: BOARD_DIR_RELATIVE, boards })
      }
      if (action === 'read') {
        const id = normalizeBoardId(args.board)
        const record = await readBoard(cwd, id)
        const meta = boardMeta(record)
        if (args.detail === 'full') return success('read', { board: { ...meta, data: record.data } })
        return success('read', { board: { ...meta, ...summarizeBoard(record) } })
      }
      if (action === 'write') {
        const id = normalizeBoardId(args.board)
        const format = args.format || 'drawnix'
        const converted = await convertContent(format, args.content)
        let existingName
        try {
          existingName = (await readBoard(cwd, id)).name
        } catch (error) {
          if (!(error instanceof BoardStoreError) || error.code !== 'BOARD_NOT_FOUND') throw error
        }
        const record = await writeBoard(cwd, id, converted, {
          name: args.name !== undefined ? args.name : existingName,
          fallbackName: id,
        })
        ctx.drawnixHub.publish(cwd, id, record.rev)
        return success('write', {
          board: boardMeta(record),
          message: `Board "${record.name}" was written from ${format} content.`,
        })
      }
      if (action === 'delete') {
        if (!args.board) throw new Error('delete requires a board id')
        const deleted = await deleteBoard(cwd, args.board)
        ctx.drawnixHub.publish(cwd, deleted.id, 'deleted')
        return success('delete', { board: deleted, message: `Board "${deleted.id}" was deleted.` })
      }
      throw new Error(`unknown action: ${String(action)}`)
    },
  }
}

function jsonResponse(status, body) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

function httpErrorStatus(error) {
  if (!(error instanceof BoardStoreError)) return 500
  if (error.code === 'BOARD_NOT_FOUND' || error.code === 'SESSION_NOT_FOUND') return 404
  if (error.code === 'BOARD_CONFLICT' || error.code === 'BOARD_EXISTS') return 409
  if (
    error.code === 'INVALID_BOARD_ID'
    || error.code === 'INVALID_BOARD'
    || error.code === 'INVALID_SESSION'
    || error.code === 'BOARD_TOO_LARGE'
  ) return 400
  if (error.code === 'INVALID_BOARD_FILE') return 422
  return 500
}

function errorBody(error) {
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ...(error && typeof error === 'object' && 'code' in error ? { code: error.code } : {}),
    ...(error && typeof error === 'object' && 'currentRev' in error ? { rev: error.currentRev } : {}),
  }
}

function sessionCwd(ctx, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new BoardStoreError('INVALID_SESSION', 'sessionId is required')
  }
  const session = ctx.sessions.get(sessionId)
  if (!session) throw new BoardStoreError('SESSION_NOT_FOUND', 'Session not found or no longer live')
  return ctx.workingDirectory.get(session)
}

/**
 * Per-workspace change hub. Every write path (Agent tool and UI save) calls
 * `publish`; every open board tab holds one WebSocket and receives the frame
 * immediately, so an Agent edit appears without waiting for a poll tick.
 * Sockets are keyed by workspace directory, so a frame never reaches a tab
 * that shows another workspace's boards.
 */
function createChangeHub() {
  const sockets = new Map() // cwd -> Set<WebSocket>
  const attach = (cwd, ws) => {
    let set = sockets.get(cwd)
    if (!set) {
      set = new Set()
      sockets.set(cwd, set)
    }
    set.add(ws)
    ws.on('close', () => {
      set.delete(ws)
      if (set.size === 0) sockets.delete(cwd)
    })
  }
  const publish = (cwd, board, rev) => {
    const frame = JSON.stringify({ board, rev })
    for (const ws of sockets.get(cwd) ?? []) {
      if (ws.readyState === 1 /* OPEN */) {
        try {
          ws.send(frame)
        } catch {
          // A socket that failed mid-send is closed by its own handler; skip it.
        }
      }
    }
  }
  const close = () => {
    for (const set of sockets.values()) for (const ws of set) ws.close()
    sockets.clear()
  }
  return { attach, publish, close }
}

/** Admit an upgrade through DSH's connection fence; `false` refuses the socket. */
function createAdmit(ctx) {
  let admit
  ctx.inject(['connection.authentication'], providerCtx => {
    const connection = providerCtx.connection
    const call = connection.admit
    admit = req => {
      const verdict = call.call(connection, req)
      return !(verdict !== null && typeof verdict === 'object' && 'rejection' in verdict)
    }
  })
  return req => {
    if (admit === undefined) return false
    return admit(req)
  }
}

async function handleHttp(ctx, request) {
  const url = new URL(request.url)
  if (request.method === 'GET') {
    try {
      const action = url.searchParams.get('action') || 'list'
      const sessionId = url.searchParams.get('sessionId')
      const cwd = sessionCwd(ctx, sessionId)
      if (action === 'list') {
        return jsonResponse(200, { ok: true, boards: await listBoards(cwd) })
      }
      if (action === 'read') {
        const record = await readBoard(cwd, normalizeBoardId(url.searchParams.get('board')))
        return jsonResponse(200, { ok: true, board: record })
      }
      return jsonResponse(400, { ok: false, error: `unknown GET action: ${action}` })
    } catch (error) {
      return jsonResponse(httpErrorStatus(error), errorBody(error))
    }
  }
  if (request.method === 'POST') {
    let body
    try {
      body = await request.json()
    } catch {
      return jsonResponse(400, { ok: false, error: 'request body must be valid JSON' })
    }
    try {
      const cwd = sessionCwd(ctx, body && body.sessionId)
      if (body.action === 'save') {
        const id = normalizeBoardId(body.board)
        const data = normalizeBoardData(body.data, {
          name: body.name,
          fallbackName: id,
          fallbackId: id,
        })
        const record = await writeBoard(cwd, id, data, {
          expectedRev: body.baseRev,
          name: body.name,
          fallbackName: id,
        })
        ctx.drawnixHub.publish(cwd, id, record.rev)
        return jsonResponse(200, { ok: true, board: boardMeta(record) })
      }
      if (body.action === 'create') {
        const id = normalizeBoardId(body.board)
        const record = await createBoard(cwd, id, body.name)
        ctx.drawnixHub.publish(cwd, id, record.rev)
        return jsonResponse(200, { ok: true, board: boardMeta(record) })
      }
      if (body.action === 'delete') {
        const deleted = await deleteBoard(cwd, normalizeBoardId(body.board))
        ctx.drawnixHub.publish(cwd, deleted.id, 'deleted')
        return jsonResponse(200, { ok: true, board: deleted })
      }
      return jsonResponse(400, { ok: false, error: `unknown POST action: ${String(body && body.action)}` })
    } catch (error) {
      return jsonResponse(httpErrorStatus(error), errorBody(error))
    }
  }
  return jsonResponse(405, { ok: false, error: 'method not allowed' })
}

export function apply(ctx) {
  const hub = createChangeHub()
  // Cordis forbids ad-hoc properties on ctx; `provide` is the sanctioned way
  // for a plugin to expose a value, and it is withdrawn when the plugin unloads.
  ctx.provide('drawnixHub', hub)
  const admit = createAdmit(ctx)
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD })
  ctx.effect(() => ctx.webServer.registerUpgrade({
    auth: 'anonymous',
    path: WS_PATH,
    handler: (req, socket, head) => {
      if (!admit(req)) {
        socket.destroy()
        return
      }
      const sessionId = new URL(req.url ?? '/', 'http://dsh.internal').searchParams.get('sessionId')
      let cwd
      try {
        cwd = sessionCwd(ctx, sessionId)
      } catch {
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, ws => {
        hub.attach(cwd, ws)
        ws.on('error', () => {
          ws.close()
        })
        ws.send(JSON.stringify({ op: 'ready' }))
      })
    },
  }), 'dsh-drawnix: board change WebSocket')
  ctx.effect(() => () => {
    hub.close()
    wss.close()
  }, 'dsh-drawnix: WebSocket teardown')
  ctx.tools.register(buildTool(ctx))
  registerSkill(ctx)
  ctx.connection.fetch.register({
    path: API_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: request => handleHttp(ctx, request),
  })
}
