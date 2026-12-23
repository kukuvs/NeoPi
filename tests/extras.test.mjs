import test from 'node:test'
import assert from 'node:assert/strict'
import { createTodoList, initNeoPiExtras } from '../engine/extensions/neopi-extras.ts'

test('session todo list validates and manages items', () => {
  const todos = createTodoList()
  const item = todos.add('  Check build  ')
  assert.deepEqual(item, { id: 1, text: 'Check build', done: false })
  assert.deepEqual(todos.setDone(1, true), { id: 1, text: 'Check build', done: true })
  assert.deepEqual(todos.list(), [{ id: 1, text: 'Check build', done: true }])
  assert.equal(todos.remove(1).text, 'Check build')
  assert.deepEqual(todos.list(), [])
  assert.throws(() => todos.add('  '), /Todo text/)
  assert.throws(() => todos.remove(1), /not found/)
  assert.throws(() => todos.add('bad\ntext'), /printable/)
  for (let i = 0; i < 100; i++) todos.add(`item ${i}`)
  assert.throws(() => todos.add('overflow'), /100 items/)
  todos.clear()
  assert.deepEqual(todos.list(), [])
})

test('registers a local todo tool with validated actions', async () => {
  let tool, command, listener
  initNeoPiExtras({ registerTool(value) { tool = value }, registerCommand(name, value) { if(name === 'todo') command = value }, on(name, fn) { assert.equal(name, 'session_start'); listener = fn } })
  assert.equal(tool.name, 'neopi_todo')
  const added = await tool.execute('x', { action: 'add', text: 'Review' })
  assert.match(added.content[0].text, /Review/)
  const listed = await tool.execute('x', { action: 'list' })
  assert.match(listed.content[0].text, /Review/)
  await assert.rejects(() => tool.execute('x', { action: 'unknown' }), /Unsupported/)
  const notices = []
  const ctx = { hasUI: true, ui: { notify(...args) { notices.push(args) } } }
  await command.handler('add Keep local', ctx)
  await command.handler('done 2', ctx)
  await command.handler('reopen 2', ctx)
  await command.handler('remove 2', ctx)
  assert.equal(notices.length, 4)
  listener()
  assert.match((await tool.execute('x', { action: 'list' })).content[0].text, /\[\]/)
  await assert.rejects(() => command.handler('list', { hasUI: false }), /UI required/)
})

test('minimal change request is only drafted in the local editor', async () => {
  let draft, cmd
  initNeoPiExtras({ registerTool(){}, registerCommand(name, c){ if(name === 'ponytail') cmd = c } })
  const ctx = { hasUI:true, ui:{ setEditorText(text){ draft=text } } }
  await cmd.handler('lite fix it', ctx)
  const lite = draft
  await cmd.handler('full fix it', ctx)
  assert.ok(draft.length > lite.length && draft.endsWith('fix it'))
  await assert.rejects(() => cmd.handler('bad', ctx))
})

test('does not register worker tools or commands', () => {
  const prior = process.env.PI_SUBAGENT_AGENT
  process.env.PI_SUBAGENT_AGENT = '1'
  try {
    let registrations = 0
    initNeoPiExtras({ registerTool() { registrations++ }, registerCommand() { registrations++ } })
    assert.equal(registrations, 0)
  } finally {
    if (prior === undefined) delete process.env.PI_SUBAGENT_AGENT
    else process.env.PI_SUBAGENT_AGENT = prior
  }
})
