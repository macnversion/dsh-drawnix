import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { apply } from '../src/host/plugin.js'
import { WebSocket } from 'ws'
import { BOARD_DIR_RELATIVE, listBoards, readBoard } from '../src/host/board-store.js'

function fakeContext(cwd) {
  const captured = {}
  const ctx = {
    tools: {
      register(tool) {
        captured.tool = tool
        return () => {}
      },
    },
    connection: {
      fetch: {
        register(route) {
          captured.route = route
          return async () => {}
        },
      },
    },
    sessions: {
      get(id) {
        return id === 'test-session' ? { id: 'test-session' } : undefined
      },
    },
    workingDirectory: {
      get() {
        return cwd
      },
    },
    webServer: {
      registerUpgrade(route) {
        captured.upgrade = route
        return () => {}
      },
    },
    skills: { registerProvider(create) { captured.skillProvider = create({ signal: new AbortController().signal, invalidate() {} }); return () => {} } },
    logger: { warn() {} },
    provide(name, value) {
      ctx[name] = value
      return () => {}
    },
    inject(_names, callback) {
      // The plugin only injects connection.authentication to build its fence.
      callback({ connection: { admit: () => ({ peer: { kind: 'owner' } }) } })
    },
    effect(fn, _label) {
      const dispose = fn()
      captured.disposers.push(dispose)
      return dispose
    },
  }
  captured.disposers = []
  captured.ctx = ctx
  return { ctx, captured }
}

/**
 * An HTTP server on an ephemeral port that forwards every upgrade to the
 * plugin's own handler. The plugin owns the WebSocketServer (noServer) and
 * calls handleUpgrade itself, so this server must only hand it the triple.
 */
async function serveWs(captured, t) {
  const server = await new Promise(resolve => {
    const s = http.createServer()
    s.listen(0, '127.0.0.1', () => resolve(s))
  })
  server.on('upgrade', (req, socket, head) => captured.upgrade.handler(req, socket, head))
  t.after(() => new Promise(resolve => server.close(() => resolve())))
  return `ws://127.0.0.1:${server.address().port}`
}

/**
 * Open a socket and buffer every frame from the start, so a frame the Host
 * sends during the handshake (its `ready` notice) is never lost before the
 * test gets around to waiting for it.
 */
function openSocket(url) {
  const socket = new WebSocket(url)
  const buffered = []
  const waiters = []
  socket.on('message', data => {
    let frame
    try { frame = JSON.parse(String(data)) } catch { return }
    const index = waiters.findIndex(w => w.predicate(frame))
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1)
      clearTimeout(waiter.timer)
      waiter.resolve(frame)
    } else {
      buffered.push(frame)
    }
  })
  const next = (predicate = () => true, timeoutMs = 3000) => new Promise((resolve, reject) => {
    const index = buffered.findIndex(predicate)
    if (index >= 0) {
      resolve(buffered.splice(index, 1)[0])
      return
    }
    const waiter = { predicate, resolve, timer: null }
    waiter.timer = setTimeout(() => {
      const i = waiters.indexOf(waiter)
      if (i >= 0) waiters.splice(i, 1)
      reject(new Error(`no frame within ${timeoutMs}ms (readyState=${socket.readyState}, buffered=${buffered.length})`))
    }, timeoutMs)
    waiters.push(waiter)
  })
  const opened = new Promise((resolve, reject) => {
    socket.on('open', resolve)
    socket.on('error', reject)
  })
  return { socket, next, opened }
}

function ctxOf(captured) {
  const ctx = captured.ctx
  return ctx
}

async function post(route, body) {
  const response = await route.fetch(new Request('http://localhost/api/dsh-drawnix', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
  return { status: response.status, body: await response.json() }
}

async function get(route, query) {
  const response = await route.fetch(new Request(`http://localhost/api/dsh-drawnix?${new URLSearchParams(query)}`))
  return { status: response.status, body: await response.json() }
}

test('tool and HTTP bridge share one workspace board', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'dsh-drawnix-plugin-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const { ctx, captured } = fakeContext(cwd)
  apply(ctx)
  assert.equal(captured.tool.name, 'drawnix_board')
  assert.equal(captured.route.path, '/api/dsh-drawnix')

  const exec = { agent: { session: { id: 'test-session' } }, signal: new AbortController().signal }
  const written = await captured.tool.execute({
    action: 'write',
    board: 'demo',
    name: '团队路线图',
    format: 'markdown',
    content: '# 路线图\n\n## 调研\n- 用户\n- 竞品\n\n## 实现\n- 插件',
  }, exec)
  assert.equal(written.ok, true)
  assert.equal(written.board.id, 'demo')
  assert.equal(written.board.name, '团队路线图')
  assert.ok(written.board.elementCount >= 1)

  const listed = await captured.tool.execute({ action: 'list' }, exec)
  assert.deepEqual(listed.boards.map(item => item.id), ['demo'])
  assert.equal(listed.boards[0].path, `${BOARD_DIR_RELATIVE}/demo.drawnix`)

  const summary = await captured.tool.execute({ action: 'read', board: 'demo' }, exec)
  assert.match(summary.board.mindmapMarkdown, /^# 路线图/m)
  assert.match(summary.board.mindmapMarkdown, /插件/)

  const full = await captured.tool.execute({ action: 'read', board: 'demo', detail: 'full' }, exec)
  const native = full.board.data
  assert.equal(native.type, 'drawnix')
  assert.equal(native.elements[0].type, 'mindmap')

  const httpList = await get(captured.route, { action: 'list', sessionId: 'test-session' })
  assert.equal(httpList.status, 200)
  assert.equal(httpList.body.boards[0].name, '团队路线图')

  const httpRead = await get(captured.route, { action: 'read', sessionId: 'test-session', board: 'demo' })
  assert.equal(httpRead.status, 200)
  assert.equal(httpRead.body.board.rev, full.board.rev)

  // Save through the UI bridge using the revision read above.
  const save = await post(captured.route, {
    action: 'save',
    sessionId: 'test-session',
    board: 'demo',
    name: '团队路线图',
    data: { ...native, elements: [] },
    baseRev: httpRead.body.board.rev,
  })
  assert.equal(save.status, 200)
  assert.equal(save.body.board.elementCount, 0)

  // A stale UI revision must be rejected, and the fresh revision must succeed.
  const stale = await post(captured.route, {
    action: 'save',
    sessionId: 'test-session',
    board: 'demo',
    name: '团队路线图',
    data: native,
    baseRev: httpRead.body.board.rev,
  })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.code, 'BOARD_CONFLICT')
  assert.equal(stale.body.rev, save.body.board.rev)

  const overwrite = await post(captured.route, {
    action: 'save',
    sessionId: 'test-session',
    board: 'demo',
    name: '团队路线图',
    data: native,
  })
  assert.equal(overwrite.status, 200)

  const raw = JSON.parse(await readFile(path.join(cwd, BOARD_DIR_RELATIVE, 'demo.drawnix'), 'utf8'))
  assert.equal(raw.type, 'drawnix')
  assert.equal(raw.elements[0].type, 'mindmap')
  assert.equal(raw.theme.themeColorMode, 'default')

  // A malformed file must not mask the readable board in list results.
  await writeFile(path.join(cwd, BOARD_DIR_RELATIVE, 'broken.drawnix'), '{ nope', 'utf8')
  assert.deepEqual((await listBoards(cwd)).map(item => item.id), ['demo'])

  // The Mermaid path converts twice in one process (the DOM shims must survive repeated calls).
  const mermaid1 = await captured.tool.execute({
    action: 'write',
    board: 'flow',
    format: 'mermaid',
    content: 'flowchart LR\n A[安装] --> B[白板] --> C[Agent 工具]',
  }, exec)
  assert.equal(mermaid1.ok, true)
  const mermaid2 = await captured.tool.execute({
    action: 'write',
    board: 'flow2',
    format: 'mermaid',
    content: 'flowchart LR\n A[Alpha] --> B[Beta]',
  }, exec)
  assert.equal(mermaid2.ok, true)
  assert.ok((await readBoard(cwd, 'flow')).elementCount >= 5)
  const widths = (await readBoard(cwd, 'flow')).data.elements
    .filter(element => element.type === 'geometry')
    .map(element => element.points[1][0] - element.points[0][0])
  assert.ok(widths.every(width => width >= 44), `CJK Mermaid labels need enough width, got ${widths}`)

  const deleted = await captured.tool.execute({ action: 'delete', board: 'demo' }, exec)
  assert.equal(deleted.ok, true)
  assert.equal((await listBoards(cwd)).some(item => item.id === 'demo'), false)

  const missing = await get(captured.route, { action: 'read', sessionId: 'test-session', board: 'demo' })
  assert.equal(missing.status, 404)
  const badSession = await get(captured.route, { action: 'list', sessionId: 'nope' })
  assert.equal(badSession.status, 404)
})

test('Agent writes are pushed to the open tab over WebSocket', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'dsh-drawnix-ws-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const { ctx, captured } = fakeContext(cwd)
  apply(ctx)
  t.after(() => { for (const dispose of captured.disposers) dispose?.() })
  assert.equal(captured.upgrade.path, '/dsh-drawnix/ws')
  const base = await serveWs(captured, t)
  const exec = { agent: { session: { id: 'test-session' } }, signal: new AbortController().signal }

  const live = openSocket(`${base}/dsh-drawnix/ws?sessionId=test-session`)
  await live.opened
  const socket = live.socket
  assert.deepEqual(await live.next(frame => frame.op === 'ready'), { op: 'ready' })

  // An Agent write must arrive as a frame without the client asking for it.
  const written = await captured.tool.execute({ action: 'write', board: 'live', format: 'markdown', content: '# Live\n- a' }, exec)
  const frame = await live.next(f => f.board === 'live')
  assert.deepEqual(frame, { board: 'live', rev: written.board.rev })

  // A UI save through the HTTP bridge publishes the same shape.
  const saved = await post(captured.route, {
    action: 'save', sessionId: 'test-session', board: 'live', name: 'Live',
    data: written.board ? { elements: [] } : { elements: [] }, baseRev: written.board.rev,
  })
  assert.equal(saved.status, 200)
  const saveFrame = await live.next(f => f.board === 'live' && f.rev === saved.body.board.rev)
  assert.equal(saveFrame.rev, saved.body.board.rev)

  // A delete is announced as rev 'deleted' so the tab can react to a removed file.
  await captured.tool.execute({ action: 'delete', board: 'live' }, exec)
  const deleted = await live.next(f => f.board === 'live' && f.rev === 'deleted')
  assert.equal(deleted.rev, 'deleted')

  // A socket for a different workspace must not receive this workspace's frames.
  const otherCwd = await mkdtemp(path.join(tmpdir(), 'dsh-drawnix-ws-other-'))
  t.after(() => rm(otherCwd, { recursive: true, force: true }))
  const otherSession = { id: 'other-session' }
  ctx.sessions.get = id => (id === 'test-session' ? { id: 'test-session' } : id === 'other-session' ? otherSession : undefined)
  ctx.workingDirectory.get = session => (session === otherSession ? otherCwd : cwd)
  const otherLive = openSocket(`${base}/dsh-drawnix/ws?sessionId=other-session`)
  await otherLive.opened
  const other = otherLive.socket
  await otherLive.next(f => f.op === 'ready')
  let leaked = false
  const onLeak = data => { if (JSON.parse(String(data)).board) leaked = true }
  other.on('message', onLeak)
  await captured.tool.execute({ action: 'write', board: 'main', format: 'markdown', content: '# Main' }, exec)
  await live.next(f => f.board === 'main')
  await new Promise(resolve => setTimeout(resolve, 150))
  other.off('message', onLeak)
  assert.equal(leaked, false, 'a frame crossed workspace boundaries')

  // An unknown session is refused before the upgrade completes.
  const refused = new WebSocket(`${base}/dsh-drawnix/ws?sessionId=nope`)
  const refusedOutcome = await new Promise(resolve => {
    refused.on('error', () => resolve('error'))
    refused.on('close', () => resolve('closed'))
    refused.on('open', () => resolve('open'))
  })
  assert.notEqual(refusedOutcome, 'open')

  socket.close()
  other.close()
})

test('the drawnix skill is discoverable and loads the authoring guide', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'dsh-drawnix-skill-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const { captured } = fakeContext(cwd)
  apply(ctxOf(captured))
  const provider = captured.skillProvider
  assert.equal(provider.name, 'dsh-drawnix')
  const listed = await provider.list({})
  assert.equal(listed.complete, true)
  assert.equal(listed.candidates.length, 1)
  const candidate = listed.candidates[0]
  assert.equal(candidate.name, 'drawnix')
  assert.equal(candidate.invocation.modelInvocable, true)
  assert.match(candidate.description, /drawnix_board/)
  const skill = await provider.get(candidate, {})
  assert.equal(skill.name, 'drawnix')
  assert.equal(skill.content.includes('## Pick the format'), true)
  assert.equal(skill.content.includes('```json'), true, 'skill must carry copy-paste examples')
  // The skill must not start with its frontmatter: that metadata is not instructions.
  assert.equal(skill.content.startsWith('---'), false)
})
