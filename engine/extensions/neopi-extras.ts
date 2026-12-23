// Small, session-local todo list. No files, network, shell, or imported packages.
const reply = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], details: {} })

export function createTodoList() {
  const items: Array<{ id: number; text: string; done: boolean }> = []
  let nextId = 1
  return {
    clear() { items.length = 0; nextId = 1 },
    list() { return items.map(item => ({ ...item })) },
    add(text: unknown) {
      if (typeof text !== 'string' || !text.trim() || text.length > 500 || /[\x00-\x1f\x7f-\x9f]/.test(text)) throw new Error('Todo text must contain 1 to 500 printable characters')
      if (items.length >= 100) throw new Error('Todo list is limited to 100 items')
      const item = { id: nextId++, text: text.trim(), done: false }
      items.push(item)
      return { ...item }
    },
    setDone(id: unknown, done: unknown) {
      if (!Number.isSafeInteger(id) || (done !== true && done !== false)) throw new Error('A valid id and boolean done value are required')
      const item = items.find(row => row.id === id)
      if (!item) throw new Error('Todo item not found')
      item.done = done
      return { ...item }
    },
    remove(id: unknown) {
      if (!Number.isSafeInteger(id)) throw new Error('A valid id is required')
      const index = items.findIndex(row => row.id === id)
      if (index < 0) throw new Error('Todo item not found')
      return items.splice(index, 1)[0]
    },
  }
}

export function initNeoPiExtras(pi: any) {
  if (process.env.PI_SUBAGENT_AGENT) return
  const todos = createTodoList()
  pi.registerCommand?.('ponytail', {
    description: 'Prepare an editable minimal-change request · /ponytail full|lite [task]',
    handler: async (arg: string, ctx: any) => {
      if (!ctx?.hasUI || typeof ctx.ui?.setEditorText !== 'function') throw Error('Local interactive UI required')
      const m = /^(full|lite)(?:\s+([\s\S]+))?$/.exec(arg.trim() || 'full')
      if (!m) throw Error('Usage: /ponytail full|lite [task]')
      const brief = 'Используй простейшее достаточное решение. Сохрани существующее поведение и проверь результат.'
      const extra = ' Сначала проверь, решается ли задача настройкой или существующей функцией. Избегай лишних зависимостей и изменений вне задачи.'
      ctx.ui.setEditorText(brief + (m[1] === 'full' ? extra : '') + '\n' + (m[2] || ctx.ui.getEditorText?.() || ''))
    },
  })
  pi.on?.('session_start', () => todos.clear())
  pi.registerCommand?.('todo', { description: 'Owner-local todo list · /todo list | add <text> | done <id> | reopen <id> | remove <id>', handler: async (arg: string, ctx: any) => {
    if (!ctx?.hasUI) throw new Error('Local interactive UI required')
    const input = String(arg || '').trim()
    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(input)
    const action = match?.[1] || 'list', rest = match?.[2] || ''
    if (action === 'list') {
      if (rest) throw new Error('Usage: /todo list')
      const rows = todos.list()
      await ctx.ui.notify(rows.length ? rows.map(x => `${x.done ? '[x]' : '[ ]'} ${x.id}. ${x.text}`).join('\n') : 'Список задач пуст.', 'info')
      return rows
    }
    if (action === 'add') {
      const item = todos.add(rest)
      await ctx.ui.notify(`Добавлено: ${item.id}. ${item.text}`, 'info')
      return item
    }
    if (['done', 'reopen', 'remove'].includes(action)) {
      if (!/^[1-9]\d*$/.test(rest)) throw new Error(`Usage: /todo ${action} <id>`)
      const id = Number(rest)
      const item = action === 'remove' ? todos.remove(id) : todos.setDone(id, action === 'done')
      await ctx.ui.notify(action === 'remove' ? `Удалено: ${item.text}` : `${action === 'done' ? 'Готово' : 'Возвращено'}: ${item.text}`, 'info')
      return item
    }
    throw new Error('Usage: /todo list | add <text> | done <id> | reopen <id> | remove <id>')
  } })
  pi.registerTool({ name: 'neopi_todo', label: 'Session todo list', description: 'Manage a small todo list held only in this NeoPi process. It is cleared when the process exits.',
    parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: { action: { type: 'string', enum: ['list', 'add', 'done', 'remove'] }, text: { type: 'string', maxLength: 500 }, id: { type: 'integer', minimum: 1 }, done: { type: 'boolean' } } },
    async execute(_id: string, args: any, signal?: AbortSignal) {
      signal?.throwIfAborted()
      if (args.action === 'list') return reply(todos.list())
      if (args.action === 'add') return reply(todos.add(args.text))
      if (args.action === 'done') return reply(todos.setDone(args.id, args.done ?? true))
      if (args.action === 'remove') return reply(todos.remove(args.id))
      throw new Error('Unsupported todo action')
    },
  })
}

export default function register(pi: any) { initNeoPiExtras(pi) }
