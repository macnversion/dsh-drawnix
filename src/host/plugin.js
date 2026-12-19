/**
 * Host half: one workspace-backed Agent tool and one authenticated HTTP bridge
 * for the Drawnix tab. Both call the shared board-store functions.
 */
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

export const inject = ['tools', 'sessions', 'workingDirectory', 'connection']

const TOOL_NAME = 'drawnix_board'
const API_PATH = '/api/dsh-drawnix'

const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'read', 'write', 'delete'],
      description: 'list boards, read one board, write/create-replace one board, or delete one board.',
    },
    board: {
      type: 'string',
      description: 'Board id: 1-64 ASCII letters, digits, hyphens or underscores. Defaults to "main" for list/read/write; delete requires it.',
    },
    name: {
      type: 'string',
      description: 'Human-readable board name for write. Omit to preserve an existing board name.',
    },
    format: {
      type: 'string',
      enum: ['drawnix', 'markdown', 'mermaid'],
      description: 'Input format for write: native Drawnix JSON (default), a Markdown outline for a mind map, or a Mermaid diagram.',
    },
    content: {
      type: 'string',
      description: 'Required for write. Native Drawnix JSON text, Markdown outline text, or Mermaid definition depending on format.',
    },
    detail: {
      type: 'string',
      enum: ['summary', 'full'],
      description: 'For read: summary returns labels and connections; full also returns native elements. Defaults to summary.',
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
      'Read, create, replace, or delete Drawnix whiteboards in the current workspace. '
      + 'Boards are stored under .dsh/drawnix and are the same boards shown by the Drawnix panel in DSH. '
      + 'Actions: list; read (use detail "full" to get native JSON, "summary" for labels/connections); '
      + 'write (replaces the whole board; format "markdown" builds a mind map from an outline, '
      + '"mermaid" builds a flowchart/sequence/class diagram, "drawnix" accepts native JSON); delete. '
      + 'Read a non-empty board before replacing it if you need to preserve its existing content.',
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
        return success('write', {
          board: boardMeta(record),
          message: `Board "${record.name}" was written from ${format} content.`,
        })
      }
      if (action === 'delete') {
        if (!args.board) throw new Error('delete requires a board id')
        const deleted = await deleteBoard(cwd, args.board)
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
        return jsonResponse(200, { ok: true, board: boardMeta(record) })
      }
      if (body.action === 'create') {
        const id = normalizeBoardId(body.board)
        const record = await createBoard(cwd, id, body.name)
        return jsonResponse(200, { ok: true, board: boardMeta(record) })
      }
      if (body.action === 'delete') {
        const deleted = await deleteBoard(cwd, normalizeBoardId(body.board))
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
  ctx.tools.register(buildTool(ctx))
  ctx.connection.fetch.register({
    path: API_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: request => handleHttp(ctx, request),
  })
}
