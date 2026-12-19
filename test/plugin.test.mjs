import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apply } from '../src/host/plugin.js'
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
  }
  return { ctx, captured }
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
