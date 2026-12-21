export type BoardMeta = {
  id: string
  name: string
  rev: string
  updatedAt: string
  elementCount: number
  size: number
  path: string
}

export type BoardData = {
  type?: string
  version?: number
  source?: string
  name?: string
  elements: unknown[]
  viewport?: { zoom: number; origination?: [number, number]; [key: string]: unknown }
  theme?: { themeColorMode: string }
}

export type BoardRecord = BoardMeta & { data: BoardData }

export class ApiError extends Error {
  code?: string
  status?: number
  rev?: string

  constructor(message: string, options: { code?: string; status?: number; rev?: string } = {}) {
    super(message)
    this.name = 'ApiError'
    this.code = options.code
    this.status = options.status
    this.rev = options.rev
  }
}

const API_PATH = '/api/dsh-drawnix'

async function requestJson(url: string, init?: RequestInit): Promise<any> {
  let response: Response
  try {
    response = await fetch(url, {
      credentials: 'same-origin',
      ...init,
      headers: {
        accept: 'application/json',
        ...(init && init.body ? { 'content-type': 'application/json' } : {}),
        ...(init && init.headers ? init.headers : {}),
      },
    })
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : String(error))
  }
  let payload: any
  try {
    payload = await response.json()
  } catch {
    throw new ApiError(`Request failed (${response.status})`, { status: response.status })
  }
  if (!response.ok || !payload || payload.ok === false) {
    throw new ApiError(payload && payload.error ? payload.error : `Request failed (${response.status})`, {
      code: payload && payload.code,
      status: response.status,
      rev: payload && payload.rev,
    })
  }
  return payload
}

export async function apiList(sessionId: string): Promise<BoardMeta[]> {
  const query = new URLSearchParams({ action: 'list', sessionId })
  const payload = await requestJson(`${API_PATH}?${query.toString()}`)
  return Array.isArray(payload.boards) ? payload.boards : []
}

export async function apiRead(sessionId: string, board: string): Promise<BoardRecord> {
  const query = new URLSearchParams({ action: 'read', sessionId, board })
  const payload = await requestJson(`${API_PATH}?${query.toString()}`)
  return payload.board as BoardRecord
}

export type BoardChange = { board: string; rev: string }

/**
 * Subscribe to board changes pushed by the Host over its own WebSocket.
 *
 * The Host registers the upgrade on DSH's web server, so the page's origin is
 * the right base (`ws:`/`wss:` follows the page scheme). The returned frame is
 * tiny — a board id and its new revision — and the caller reloads that board.
 * Reconnection uses exponential backoff and stops when `onReconnect` is
 * requested, so a tab that was hidden for long re-reads once it is back.
 * @returns an unsubscribe function that closes the socket.
 */
export function subscribeBoardChanges(
  sessionId: string,
  onChange: (change: BoardChange) => void,
  onReconnect: () => void,
): () => void {
  const url = new URL('/dsh-drawnix/ws', window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.search = new URLSearchParams({ sessionId }).toString()
  let socket: WebSocket | null = null
  let failures = 0
  let retry: number | null = null
  let closed = false
  const RETRY_BASE_MS = 500
  const RETRY_MAX_MS = 15_000
  const connect = () => {
    if (closed) return
    socket = new WebSocket(url.toString())
    socket.onopen = () => {
      failures = 0
      onReconnect()
    }
    socket.onmessage = event => {
      if (closed || typeof event.data !== 'string') return
      let frame: any
      try {
        frame = JSON.parse(event.data)
      } catch {
        return
      }
      if (frame === null || typeof frame !== 'object') return
      if (frame.op === 'ready') return
      if (typeof frame.board === 'string' && typeof frame.rev === 'string') {
        onChange({ board: frame.board, rev: frame.rev })
      }
    }
    socket.onclose = () => {
      if (closed) return
      failures += 1
      retry = window.setTimeout(connect, Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS))
    }
    socket.onerror = () => {
      socket?.close()
    }
  }
  connect()
  return () => {
    closed = true
    if (retry !== null) window.clearTimeout(retry)
    socket?.close()
    socket = null
  }
}

export async function apiCreate(sessionId: string, board: string, name: string): Promise<BoardMeta> {
  const payload = await requestJson(API_PATH, {
    method: 'POST',
    body: JSON.stringify({ action: 'create', sessionId, board, name }),
  })
  return payload.board as BoardMeta
}

export async function apiSave(
  sessionId: string,
  board: string,
  data: BoardData,
  name: string,
  baseRev?: string,
): Promise<BoardMeta> {
  const payload = await requestJson(API_PATH, {
    method: 'POST',
    body: JSON.stringify({
      action: 'save',
      sessionId,
      board,
      name,
      data,
      ...(baseRev !== undefined ? { baseRev } : {}),
    }),
  })
  return payload.board as BoardMeta
}

export async function apiDelete(sessionId: string, board: string): Promise<void> {
  await requestJson(API_PATH, {
    method: 'POST',
    body: JSON.stringify({ action: 'delete', sessionId, board }),
  })
}
