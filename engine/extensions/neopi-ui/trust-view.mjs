// Keep the command surface read-only except for an explicit local stop.
export function trustCommandArgs(text = '') {
  const words = String(text).trim().split(/\s+/).filter(Boolean)
  const action = words[0] ?? 'status'
  if (['status', 'leases', 'history', 'explain'].includes(action) && words.length === 1 ||
      !words.length) return [action]
  if (action === 'stop' && words.length === 2 && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(words[1])) return words
  throw Error('Использование: /trust status | leases | stop <id> | history | explain')
}
export function trustView(action, value) {
  if (action === 'explain') return { title: 'Доверие NeoPi', description: 'Временные разрешения действуют в пределах задачи и выбранной роли.', history: [
    'R0 · наблюдение и диагностика', 'R1 · обычная работа', 'R2 · контролируемые изменения',
    'R3 · существенные последствия', 'R4 · критические или запрещённые операции',
    'Разрешение прекращается при завершении, отзыве, истечении срока или изменении политики.',
    '/trust leases · активные разрешения', '/trust stop <id> · отзыв', '/trust history · история решений',
  ] }
  if (action === 'status') return { title: 'Доверие NeoPi', description: `Профиль: ${value?.mode ?? '—'}`, history: [
    `Настроен: ${value?.configured ? 'да' : 'нет'}`, `Активные разрешения: ${Array.isArray(value?.active) ? value.active.length : value?.active ?? 0}`,
    '/trust leases · разрешения', '/trust explain · уровни риска',
  ] }
  if (action === 'leases' || action === 'history') {
    const rows = Array.isArray(value) ? value : []
    const history = rows.slice(-100).map(x => action === 'leases'
      ? [x.id, x.role, x.mode, x.expiresAt ? new Date(x.expiresAt).toISOString() : ''].filter(Boolean).join(' · ')
      : [x.time, x.event, x.role, x.reason, x.risk === null || x.risk === undefined ? '' : `R${x.risk}`].filter(Boolean).join(' · '))
    return { title: action === 'leases' ? 'Активные разрешения' : 'История доверия', description: history.length ? `Записей: ${history.length}` : 'Записей нет', history }
  }
  return { title: 'Разрешение отозвано', description: String(value?.id ?? ''), history: [] }
}
