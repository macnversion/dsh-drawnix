import * as React from 'react'
import { Drawnix } from '../../../drawnix/packages/drawnix/src/index'
import { BoardTransforms, PlaitBoard } from '@plait/core'
import {
  ApiError,
  apiCreate,
  apiDelete,
  apiList,
  apiRead,
  apiSave,
  subscribeBoardChanges,
  type BoardData,
  type BoardMeta,
  type BoardRecord,
} from './api'
import { BoardGlyph, ToolbarIcon } from './icons'

type Translate = (key: string, params?: Record<string, unknown>) => string

export type BoardTabProps = {
  sessionId: string
  t?: Translate
  initialLanguage?: string
  useTabInfo?: () => { tab?: { visible?: boolean } }
}

const ACTIVE_KEY_PREFIX = 'dsh-drawnix:active:'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function metaOf(record: BoardRecord): BoardMeta {
  return {
    id: record.id,
    name: record.name,
    rev: record.rev,
    updatedAt: record.updatedAt,
    elementCount: record.elementCount,
    size: record.size,
    path: record.path,
  }
}

function readStoredActive(sessionId: string): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_KEY_PREFIX + sessionId)
  } catch {
    return null
  }
}

function storeActive(sessionId: string, boardId: string): void {
  try {
    window.localStorage.setItem(ACTIVE_KEY_PREFIX + sessionId, boardId)
  } catch {
    // Local storage is a convenience here; the board itself lives in the workspace.
  }
}

function exportName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80)
  return cleaned || 'board'
}

function sameViewport(left: any, right: any): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.zoom === right.zoom
    && left.origination?.[0] === right.origination?.[0]
    && left.origination?.[1] === right.origination?.[1]
}

function boardContainerHasRoom(board: any): boolean {
  if (!board) return false
  try {
    const rect = PlaitBoard.getBoardContainer(board)?.getBoundingClientRect?.()
    return Boolean(rect && rect.width >= 240 && rect.height >= 240)
  } catch {
    return false
  }
}

const DRAWNIX_THEMES = new Set(['default', 'colorful', 'soft', 'retro', 'dark', 'starry'])

function importedViewport(value: any): BoardData['viewport'] {
  const zoom = Number(value?.zoom)
  if (value && typeof value === 'object' && Number.isFinite(zoom) && zoom > 0) {
    return { ...value, zoom }
  }
  return { zoom: 1 }
}

function importedTheme(value: any): BoardData['theme'] {
  return { themeColorMode: DRAWNIX_THEMES.has(value?.themeColorMode) ? value.themeColorMode : 'default' }
}

/**
 * The right-sidebar Drawnix tab. It loads a workspace board through the Host
 * bridge, debounces editor changes into `.dsh/drawnix/<id>.drawnix`, and
 * reconciles Agent writes with optimistic revisions.
 */
export function BoardTab(props: BoardTabProps) {
  const { sessionId } = props
  const t = props.t ?? ((key: string) => key)
  const initialLanguage = props.initialLanguage ?? 'zh'
  const useTabInfo = props.useTabInfo
  const tabInfo = useTabInfo ? useTabInfo() : null
  const visible = tabInfo?.tab?.visible !== false

  const [boards, setBoards] = React.useState<BoardMeta[]>([])
  const [activeId, setActiveIdState] = React.useState<string | null>(null)
  const [record, setRecordState] = React.useState<BoardRecord | null>(null)
  const [phase, setPhase] = React.useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = React.useState<string | null>(null)
  const [dirty, setDirtyState] = React.useState(false)
  const [saving, setSavingState] = React.useState(false)
  const [conflict, setConflictState] = React.useState(false)
  const [savedAt, setSavedAt] = React.useState<string | null>(null)
  const [newBoardOpen, setNewBoardOpen] = React.useState(false)
  const [newBoardName, setNewBoardName] = React.useState('')
  const [deleteConfirm, setDeleteConfirm] = React.useState(false)
  const [reloadToken, setReloadToken] = React.useState(0)

  const recordRef = React.useRef<BoardRecord | null>(null)
  const activeIdRef = React.useRef<string | null>(null)
  const dirtyRef = React.useRef(false)
  const savingRef = React.useRef(false)
  const conflictRef = React.useRef(false)
  const mountedRef = React.useRef(true)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const visibleRef = React.useRef(visible)
  const boardRef = React.useRef<any>(null)
  const pendingFitRef = React.useRef(false)
  const fitTimerRef = React.useRef<number | null>(null)
  const fitObserverRef = React.useRef<ResizeObserver | null>(null)
  visibleRef.current = visible

  const setRecord = React.useCallback((next: BoardRecord | null) => {
    recordRef.current = next
    setRecordState(next)
  }, [])
  const setActiveId = React.useCallback((next: string | null) => {
    activeIdRef.current = next
    setActiveIdState(next)
  }, [])
  const setDirty = React.useCallback((next: boolean) => {
    dirtyRef.current = next
    setDirtyState(next)
  }, [])
  const setSaving = React.useCallback((next: boolean) => {
    savingRef.current = next
    setSavingState(next)
  }, [])
  const setConflict = React.useCallback((next: boolean) => {
    conflictRef.current = next
    setConflictState(next)
  }, [])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  React.useEffect(() => () => {
    if (fitTimerRef.current !== null) window.clearTimeout(fitTimerRef.current)
    fitObserverRef.current?.disconnect()
  }, [])

  const loadBoard = React.useCallback(async (boardId: string, background = false): Promise<boolean> => {
    setError(null)
    if (!background) setPhase('loading')
    try {
      const next = await apiRead(sessionId, boardId)
      if (!mountedRef.current) return false
      setRecord(next)
      setDirty(false)
      setConflict(false)
      setActiveId(next.id)
      setPhase('ready')
      setSavedAt(new Date(next.updatedAt).toLocaleTimeString())
      setDeleteConfirm(false)
      storeActive(sessionId, next.id)
      setBoards(current => {
        const meta = metaOf(next)
        return current.some(item => item.id === meta.id)
          ? current.map(item => item.id === meta.id ? meta : item)
          : [...current, meta]
      })
      return true
    } catch (cause) {
      if (!mountedRef.current) return false
      if (!background) setPhase('error')
      setError(errorText(cause))
      return false
    }
  }, [sessionId, setActiveId, setConflict, setDirty, setRecord])

  // Initial list + default-board creation. Incrementing reloadToken retries it.
  React.useEffect(() => {
    let cancelled = false
    const initialize = async () => {
      setPhase('loading')
      setError(null)
      try {
        let list = await apiList(sessionId)
        if (list.length === 0) {
          try {
            await apiCreate(sessionId, 'main', t('defaultBoardName'))
          } catch (cause) {
            if (!(cause instanceof ApiError) || cause.code !== 'BOARD_EXISTS') throw cause
          }
          list = await apiList(sessionId)
        }
        if (cancelled) return
        setBoards(list)
        const stored = readStoredActive(sessionId)
        const target = list.find(item => item.id === stored)?.id
          ?? list.find(item => item.id === 'main')?.id
          ?? list[0]?.id
        if (!target) throw new Error(t('loadFailed'))
        const next = await apiRead(sessionId, target)
        if (cancelled) return
        setRecord(next)
        setActiveId(next.id)
        setDirty(false)
        setConflict(false)
        setPhase('ready')
        setSavedAt(new Date(next.updatedAt).toLocaleTimeString())
        storeActive(sessionId, next.id)
      } catch (cause) {
        if (!cancelled) {
          setError(errorText(cause))
          setPhase('error')
        }
      }
    }
    void initialize()
    return () => {
      cancelled = true
    }
    // `t` follows the active locale and is intentionally read fresh when retrying.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, reloadToken, setActiveId, setConflict, setDirty, setRecord])

  const saveNow = React.useCallback(async (force = false): Promise<boolean> => {
    const snapshot = recordRef.current
    if (!snapshot || savingRef.current) return false
    setSaving(true)
    setError(null)
    try {
      const meta = await apiSave(sessionId, snapshot.id, snapshot.data, snapshot.name, force ? undefined : snapshot.rev)
      if (!mountedRef.current) return true
      const latest = recordRef.current
      if (latest && latest.id === snapshot.id) {
        const next = {
          ...latest,
          name: meta.name,
          rev: meta.rev,
          updatedAt: meta.updatedAt,
          size: meta.size,
          elementCount: meta.elementCount,
        }
        setRecord(next)
        if (latest.data === snapshot.data) setDirty(false)
      }
      setConflict(false)
      setSavedAt(new Date().toLocaleTimeString())
      setBoards(current => current.map(item => item.id === snapshot.id ? meta : item))
      return true
    } catch (cause) {
      if (!mountedRef.current) return false
      if (cause instanceof ApiError && cause.code === 'BOARD_CONFLICT') {
        setConflict(true)
      } else {
        setError(errorText(cause))
      }
      return false
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }, [sessionId, setConflict, setDirty, setRecord, setSaving])

  // Debounced autosave. `saving` is a dependency so edits made during a save
  // schedule one more pass when that save settles. A failed save stays paused
  // until its error is dismissed, so a network outage does not cause a retry loop.
  React.useEffect(() => {
    if (!dirty || saving || conflict || error || phase !== 'ready') return
    const timer = window.setTimeout(() => {
      void saveNow()
    }, 650)
    return () => window.clearTimeout(timer)
  }, [dirty, saving, conflict, error, phase, record?.data, saveNow])

  // The tab body is unmounted while another right-sidebar tab is active. Flush
  // an edit that is still inside the debounce window so switching tabs does
  // not lose the last change.
  React.useEffect(() => () => {
    if (dirtyRef.current && !savingRef.current) void saveNow()
  }, [saveNow])

  // Reconcile external (Agent) writes. The Host pushes every board change over
  // a WebSocket, so an Agent edit appears in the open tab the moment it lands.
  // An edited board is never reloaded behind the user's back: it waits for the
  // save path to surface a conflict instead of discarding local work. After a
  // reconnect (or a hidden tab coming back) the full list is re-read once,
  // because frames sent while the socket was down are gone.
  const reloadIfIdle = React.useCallback(async (boardId?: string) => {
    if (!mountedRef.current || !recordRef.current) return
    if (dirtyRef.current || conflictRef.current || savingRef.current) return
    const current = recordRef.current
    try {
      const list = await apiList(sessionId)
      if (!mountedRef.current) return
      setBoards(list)
      const remote = list.find(item => item.id === current.id)
      if (!remote || remote.rev === current.rev) return
      if (dirtyRef.current || conflictRef.current) return
      const fresh = await apiRead(sessionId, current.id)
      if (!mountedRef.current) return
      const now = recordRef.current
      if (now && now.id === fresh.id && now.rev !== fresh.rev) {
        setRecord(fresh)
        setSavedAt(new Date(fresh.updatedAt).toLocaleTimeString())
        setError(null)
      }
    } catch {
      // A background reconciliation failure must not replace an editable board with an error page.
    }
  }, [sessionId, setRecord])

  React.useEffect(() => {
    if (phase !== 'ready') return
    let timer: number | null = null
    const onChange = () => {
      // Coalesce a burst of frames (one per step of an Agent run) into one reload.
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        void reloadIfIdle()
      }, 80)
    }
    const onReconnect = () => {
      if (document.visibilityState === 'hidden') return
      void reloadIfIdle()
    }
    const unsubscribe = subscribeBoardChanges(sessionId, onChange, onReconnect)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void reloadIfIdle()
    }
    document.addEventListener('visibilitychange', onVisible)
    void reloadIfIdle()
    // Fallback: a board can also change without a push — a file edited outside
    // the Host (editor, git checkout, another process) never passes through the
    // hub. A slow poll catches those; the WebSocket stays the fast path.
    const fallback = window.setInterval(() => { void reloadIfIdle() }, 5000)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(fallback)
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [phase, sessionId, reloadIfIdle])

  const handleBoardChange = React.useCallback((change: any) => {
    const current = recordRef.current
    if (!current || !change) return
    const elementsChanged = change.children !== current.data.elements
    const themeChanged = change.theme?.themeColorMode !== current.data.theme?.themeColorMode
    const viewportChanged = !sameViewport(change.viewport, current.data.viewport)
    // A selection changes the board's operations but not its document. Do not
    // turn a click into an autosave (or a spurious conflict against an Agent edit).
    if (!elementsChanged && !themeChanged && !viewportChanged) return
    // A hidden pane can emit a viewport-only change from a layout repair. Never
    // autosave a camera position measured for a collapsed pane.
    if (!visibleRef.current && !elementsChanged && !themeChanged) return
    const nextData: BoardData = {
      ...current.data,
      elements: change.children,
      viewport: change.viewport,
      theme: change.theme,
    }
    setRecord({ ...current, data: nextData })
    setDirty(true)
  }, [setDirty, setRecord])

  // Agent-created boards have no saved camera position. Fit their content once
  // the board container is laid out; user-saved viewports (with an origination)
  // are left untouched so reopening resumes the previous zoom and pan.
  const attemptFit = React.useCallback(() => {
    const board = boardRef.current
    const current = recordRef.current
    if (!board || !current) return
    if (!visibleRef.current || !boardContainerHasRoom(board)) {
      pendingFitRef.current = true
      return
    }
    if (current.data.viewport?.origination || current.data.elements.length === 0) {
      pendingFitRef.current = false
      return
    }
    pendingFitRef.current = false
    try {
      BoardTransforms.fitViewport(board)
    } catch {
      // A failed initial fit must not prevent the editor from rendering.
    }
  }, [])

  const scheduleFit = React.useCallback(() => {
    if (fitTimerRef.current !== null) window.clearTimeout(fitTimerRef.current)
    // Wait out the right-sidebar slide so the viewport is measured at its real
    // size rather than at a transient collapsed width.
    fitTimerRef.current = window.setTimeout(() => {
      fitTimerRef.current = null
      attemptFit()
    }, 200)
  }, [attemptFit])

  const handleBoardInit = React.useCallback((board: any) => {
    boardRef.current = board
    pendingFitRef.current = false
    fitObserverRef.current?.disconnect()
    try {
      const container = PlaitBoard.getBoardContainer(board)
      if (container && typeof ResizeObserver !== 'undefined') {
        fitObserverRef.current = new ResizeObserver(() => {
          if (pendingFitRef.current && visibleRef.current) scheduleFit()
        })
        fitObserverRef.current.observe(container)
      }
    } catch {
      // Fitting is best-effort; the editor is usable without a ResizeObserver.
    }
    const current = recordRef.current
    if (!current) return
    if (!visibleRef.current) {
      pendingFitRef.current = true
      return
    }
    if (!current.data.viewport?.origination && current.data.elements.length > 0) scheduleFit()
    else attemptFit()
  }, [attemptFit, scheduleFit])

  React.useEffect(() => {
    if (visible && pendingFitRef.current) scheduleFit()
  }, [visible, scheduleFit])

  const handleSelect = async (event: React.ChangeEvent<HTMLSelectElement>) => {
    const nextId = event.target.value
    if (!nextId || nextId === activeIdRef.current) return
    if (dirtyRef.current) {
      const saved = await saveNow()
      if (!saved) return
    }
    setNewBoardOpen(false)
    setDeleteConfirm(false)
    await loadBoard(nextId)
  }

  const handleCreate = async () => {
    const name = newBoardName.trim()
    if (!name) return
    if (dirtyRef.current) {
      const saved = await saveNow()
      if (!saved) return
    }
    const id = `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    try {
      const meta = await apiCreate(sessionId, id, name)
      if (!mountedRef.current) return
      setBoards(current => [...current, meta])
      setNewBoardOpen(false)
      setNewBoardName('')
      await loadBoard(meta.id)
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  const handleDelete = async () => {
    const current = recordRef.current
    if (!current) return
    try {
      await apiDelete(sessionId, current.id)
      let list = await apiList(sessionId)
      if (list.length === 0) {
        try {
          await apiCreate(sessionId, 'main', t('defaultBoardName'))
        } catch (cause) {
          if (!(cause instanceof ApiError) || cause.code !== 'BOARD_EXISTS') throw cause
        }
        list = await apiList(sessionId)
      }
      if (!mountedRef.current) return
      setBoards(list)
      setDeleteConfirm(false)
      setDirty(false)
      setConflict(false)
      const target = list[0]?.id
      if (target) await loadBoard(target)
      else setPhase('error')
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  const handleReload = async () => {
    if (dirtyRef.current) {
      const saved = await saveNow()
      if (!saved) return
    }
    const id = activeIdRef.current
    if (id) await loadBoard(id, true)
  }

  const handleLoadLatest = async () => {
    const current = recordRef.current
    if (!current) return
    try {
      const fresh = await apiRead(sessionId, current.id)
      if (!mountedRef.current) return
      setRecord(fresh)
      setDirty(false)
      setConflict(false)
      setError(null)
      setSavedAt(new Date(fresh.updatedAt).toLocaleTimeString())
      setBoards(list => list.map(item => item.id === fresh.id ? metaOf(fresh) : item))
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  const handleExport = () => {
    const current = recordRef.current
    if (!current) return
    const payload = {
      type: 'drawnix',
      version: 1,
      source: 'dsh-drawnix',
      name: current.name,
      elements: current.data.elements,
      viewport: current.data.viewport,
      theme: current.data.theme,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/vnd.drawnix+json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${exportName(current.name)}.drawnix`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files && event.target.files[0]
    event.target.value = ''
    if (!file) return
    const current = recordRef.current
    if (!current) return
    try {
      const parsed = JSON.parse(await file.text())
      if (
        !parsed
        || typeof parsed !== 'object'
        || (parsed.type !== undefined && parsed.type !== 'drawnix')
        || !Array.isArray(parsed.elements)
        || parsed.elements.length > 20000
      ) {
        throw new Error(t('importFailed'))
      }
      const nextData: BoardData = {
        ...current.data,
        elements: parsed.elements,
        viewport: importedViewport(parsed.viewport),
        theme: importedTheme(parsed.theme),
      }
      setRecord({ ...current, data: nextData })
      setDirty(true)
      setError(null)
    } catch (cause) {
      setError(cause instanceof SyntaxError ? t('importFailed') : errorText(cause))
    }
  }

  const status = saving
    ? t('saving')
    : dirty
      ? t('unsaved')
      : error
        ? t('error')
        : t('saved')
  const activeBoard = boards.find(item => item.id === activeId)

  if (phase === 'error' && !record) {
    return (
      <div className="dsh-drawnix-root" data-dsh-drawnix-root="">
        <div className="dsh-drawnix-placeholder dsh-drawnix-placeholder--error" role="alert">
          <BoardGlyph size={30} />
          <strong>{t('loadFailed')}</strong>
          <span>{error}</span>
          <button type="button" className="dsh-drawnix-text-button" onClick={() => setReloadToken(value => value + 1)}>
            {t('retry')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="dsh-drawnix-root" data-dsh-drawnix-root="">
      <div className="dsh-drawnix-toolbar" role="toolbar" aria-label={t('title')}>
        <select
          className="dsh-drawnix-select"
          aria-label={t('boardLabel')}
          title={t('boardLabel')}
          value={activeId ?? ''}
          disabled={phase !== 'ready' || saving || boards.length === 0}
          onChange={event => { void handleSelect(event) }}
        >
          {boards.map(item => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
        <span className={`dsh-drawnix-status${saving ? ' dsh-drawnix-status--busy' : ''}`} aria-live="polite" title={savedAt ?? undefined}>
          {status}
        </span>
        <button
          type="button"
          className="dsh-drawnix-icon-button"
          title={t('newBoard')}
          aria-label={t('newBoard')}
          disabled={phase !== 'ready' || saving}
          onClick={() => { setNewBoardOpen(value => !value); setDeleteConfirm(false) }}
        >
          <ToolbarIcon name="plus" />
        </button>
        <button
          type="button"
          className="dsh-drawnix-icon-button"
          title={t('importBoard')}
          aria-label={t('importBoard')}
          disabled={phase !== 'ready' || saving}
          onClick={() => fileInputRef.current && fileInputRef.current.click()}
        >
          <ToolbarIcon name="upload" />
        </button>
        <button
          type="button"
          className="dsh-drawnix-icon-button"
          title={t('exportBoard')}
          aria-label={t('exportBoard')}
          disabled={phase !== 'ready' || !record}
          onClick={handleExport}
        >
          <ToolbarIcon name="download" />
        </button>
        <button
          type="button"
          className="dsh-drawnix-icon-button"
          title={t('refresh')}
          aria-label={t('refresh')}
          disabled={phase !== 'ready' || saving}
          onClick={() => { void handleReload() }}
        >
          <ToolbarIcon name="refresh" />
        </button>
        <button
          type="button"
          className="dsh-drawnix-icon-button"
          title={t('deleteBoard')}
          aria-label={t('deleteBoard')}
          disabled={phase !== 'ready' || saving || !record}
          onClick={() => { setDeleteConfirm(true); setNewBoardOpen(false) }}
        >
          <ToolbarIcon name="trash" />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".drawnix,.json,application/json"
          hidden
          onChange={event => { void handleImportFile(event) }}
        />
      </div>

      {newBoardOpen && (
        <div className="dsh-drawnix-subbar">
          <input
            className="dsh-drawnix-input"
            value={newBoardName}
            onChange={event => setNewBoardName(event.target.value)}
            placeholder={t('namePlaceholder')}
            aria-label={t('namePlaceholder')}
            autoFocus
            onKeyDown={event => {
              if (event.key === 'Enter') void handleCreate()
              if (event.key === 'Escape') { setNewBoardOpen(false); setNewBoardName('') }
            }}
          />
          <button type="button" className="dsh-drawnix-text-button dsh-drawnix-text-button--primary" onClick={() => { void handleCreate() }}>
            {t('create')}
          </button>
          <button type="button" className="dsh-drawnix-text-button" onClick={() => { setNewBoardOpen(false); setNewBoardName('') }}>
            {t('cancel')}
          </button>
        </div>
      )}

      {deleteConfirm && activeBoard && (
        <div className="dsh-drawnix-banner dsh-drawnix-banner--danger" role="alert">
          <span className="dsh-drawnix-banner-text">{t('confirmDelete', { name: activeBoard.name })}</span>
          <button type="button" className="dsh-drawnix-text-button dsh-drawnix-text-button--danger" onClick={() => { void handleDelete() }}>
            {t('confirm')}
          </button>
          <button type="button" className="dsh-drawnix-text-button" onClick={() => setDeleteConfirm(false)}>
            {t('cancel')}
          </button>
        </div>
      )}

      {conflict && (
        <div className="dsh-drawnix-banner" role="alert">
          <span className="dsh-drawnix-banner-text">{t('conflict')}</span>
          <button type="button" className="dsh-drawnix-text-button" onClick={() => { void handleLoadLatest() }}>
            {t('loadLatest')}
          </button>
          <button type="button" className="dsh-drawnix-text-button dsh-drawnix-text-button--primary" onClick={() => { void saveNow(true) }}>
            {t('overwrite')}
          </button>
        </div>
      )}

      {error && record && (
        <div className="dsh-drawnix-banner dsh-drawnix-banner--danger" role="alert">
          <span className="dsh-drawnix-banner-text">{error}</span>
          <button type="button" className="dsh-drawnix-icon-button" aria-label={t('dismiss')} title={t('dismiss')} onClick={() => setError(null)}>
            <ToolbarIcon name="close" size={14} />
          </button>
        </div>
      )}

      <div className="dsh-drawnix-canvas">
        {phase === 'loading' && !record && (
          <div className="dsh-drawnix-placeholder">
            <BoardGlyph size={28} />
            <span>{t('loading')}</span>
          </div>
        )}
        {record && (
          <Drawnix
            key={record.id}
            value={record.data.elements as any}
            viewport={record.data.viewport as any}
            theme={record.data.theme as any}
            initialLanguage={initialLanguage as any}
            tutorial={false}
            onChange={handleBoardChange}
            afterInit={handleBoardInit}
          />
        )}
      </div>
    </div>
  )
}
