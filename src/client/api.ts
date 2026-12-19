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
