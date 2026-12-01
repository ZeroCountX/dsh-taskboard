/**
 * Task board — host half.
 *
 * One board file per workspace lives at `<session cwd>/.dsh-taskboard/board.json`.
 * Every conversation in the workspace opens the same file, so a task made in one
 * chat is visible in the next one. This module is the only writer: the
 * `task_board` tool (the model) and the `/task` command (the sidebar buttons and
 * the composer) both go through the same store, so a click and a tool call can
 * never interleave into a lost update.
 *
 * The board is deliberately plain JSON in the workspace: it survives restarts,
 * the user can read or edit it by hand, and it costs no session log events.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const DIR = '.dsh-taskboard'
const FILE = 'board.json'
const VERSION = 2
const STATUSES = new Set(['todo', 'doing', 'blocked', 'done'])

const USAGE = [
  '用法：',
  '  /task                 看任务栏',
  '  /task start <id>      开始',
  '  /task done <id>       标记完成',
  '  /task accept <id>     确认（老师点头）',
  '  /task block <id>      标为卡住',
  '  /task up <id>         往上挪一位',
  '  /task down <id>       往下挪一位',
  '  /task next            下一个该做的',
  '  /task clear-done      收起已完成',
  '  /task clear           清空',
].join('\n')

/** ISO timestamp for every mutation. */
function stamp() {
  return new Date().toISOString()
}

/** Trim and cap free text, keeping its line breaks. */
function clip(value, max) {
  const text = String(value ?? '').replace(/\r\n/g, '\n').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Trim a one-line label. */
function line(value, max) {
  return clip(value, max).replace(/\s+/g, ' ')
}

/** Clamp a priority to 0..3 (0 is highest). */
function priority(value, fallback = 2) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(3, Math.max(0, Math.round(number)))
}

/** Normalise one step entry from loose model input. */
function step(raw, index) {
  if (typeof raw === 'string') {
    return { n: index + 1, text: line(raw, 200), how: '', status: 'todo' }
  }
  const record = raw ?? {}
  const status = STATUSES.has(record.status) ? record.status : 'todo'
  return {
    n: index + 1,
    text: line(record.text ?? record.title ?? `步骤 ${index + 1}`, 200),
    how: clip(record.how ?? record.detail ?? '', 800),
    status,
  }
}

/** Normalise the whole steps array. */
function steps(raw) {
  if (!Array.isArray(raw)) return []
  return raw.filter(item => item !== null && item !== undefined).map(step)
}

/** Sorting bucket: work in progress first, finished last. */
function bucket(task) {
  if (task.status === 'doing') return 0
  if (task.status === 'todo') return 1
  if (task.status === 'blocked') return 2
  return 3
}

/** Board order: status bucket, priority, manual order, creation sequence. */
function sorted(tasks) {
  // Manual order wins inside a status bucket: pressing ▲▼ must move the card
  // where the teacher expects it, even if a neighbour was created with a
  // higher priority. Priority still decides `nextTask` and breaks ties.
  return [...tasks].sort((left, right) =>
    bucket(left) - bucket(right)
    || (left.order ?? 0) - (right.order ?? 0)
    || (left.priority ?? 2) - (right.priority ?? 2)
    || (left.seq ?? 0) - (right.seq ?? 0))
}

/** Whether every dependency of a task is done. */
function ready(task, tasks) {
  const deps = Array.isArray(task.deps) ? task.deps : []
  if (deps.length === 0) return true
  return deps.every(id => tasks.some(other => other.id === id && other.status === 'done'))
}

/** The task to work on now: the first ready, unfinished task in board order. */
function nextTask(board) {
  return board.tasks
    .filter(task => task.status !== 'done' && ready(task, board.tasks))
    .sort((left, right) =>
      (left.priority ?? 2) - (right.priority ?? 2)
      || (left.order ?? 0) - (right.order ?? 0)
      || (left.seq ?? 0) - (right.seq ?? 0))[0]
}

/** Find one task by id or by its bare sequence number. */
function find(board, id) {
  const key = String(id ?? '').trim()
  const task = board.tasks.find(item => item.id === key || String(item.seq) === key)
  if (task === undefined) throw new Error(`没有编号为「${key}」的任务；先 /task 看一遍编号。`)
  return task
}

/** Render the board as compact text for the model and the command result. */
function render(board, detailed = false) {
  const tasks = sorted(board.tasks)
  if (tasks.length === 0) return '任务栏是空的。多步骤工作开始前，先用 task_board action=add 建任务卡。'
  const done = tasks.filter(task => task.status === 'done').length
  const lines = [`任务栏：${tasks.length} 项，已完成 ${done} 项${done === tasks.length ? '（全部完成）' : ''}`]
  for (const task of tasks) {
    const mark = task.status === 'done' ? 'x' : task.status === 'doing' ? '>' : task.status === 'blocked' ? '!' : ' '
    const flags = [
      task.accepted ? '' : '待确认',
      Array.isArray(task.deps) && task.deps.length > 0 && !ready(task, board.tasks) ? `等 ${task.deps.join('/')}` : '',
    ].filter(Boolean).join('，')
    const progress = task.steps.length > 0 ? ` 步骤 ${task.steps.filter(item => item.status === 'done').length}/${task.steps.length}` : ''
    lines.push(`[${mark}] ${task.id} ${task.title}${flags ? `（${flags}）` : ''}${progress}`)
    if (detailed) {
      if (task.why) lines.push(`     为什么：${task.why}`)
      if (task.accept) lines.push(`     完成判据：${task.accept}`)
      if (task.how) lines.push(`     怎么做：${task.how.split('\n').join('\n              ')}`)
      for (const item of task.steps) {
        const done2 = item.status === 'done' ? 'x' : item.status === 'doing' ? '>' : ' '
        lines.push(`     [${done2}] ${item.n}. ${item.text}${item.how ? ` — ${item.how}` : ''}`)
      }
    }
  }
  const next = nextTask(board)
  if (next !== undefined) lines.push(`下一个：${next.id} ${next.title}`)
  return lines.join('\n')
}

/** Resolve the session's working directory and its board file. */
function createStore(ctx) {
  const roots = new Map()

  /** The workspace root for one agent, cached per session. */
  async function root(agent, signal) {
    const key = String(agent?.id ?? 'unknown')
    const cached = roots.get(key)
    if (cached !== undefined) return cached
    let value
    try {
      value = await ctx.workingDirectory.ensure(agent, signal)
    } catch {
      value = undefined
    }
    if (value === undefined || value === null || value === '') {
      try {
        value = ctx.sandboxPolicy?.resolve?.({ session: agent?.session })?.workspaceRoot
      } catch {
        value = undefined
      }
    }
    if (value === undefined || value === null || value === '') value = process.cwd()
    roots.set(key, value)
    return value
  }

  /** The one board file every conversation in this workspace shares. */
  async function fileOf(agent, signal) {
    const base = await root(agent, signal)
    return { file: join(base, DIR, FILE) }
  }

  /** One conversation's slice of the document. */
  function entryOf(doc, sessionId) {
    const existing = doc.sessions[sessionId]
    if (existing !== undefined && existing !== null && typeof existing === 'object') {
      if (!Array.isArray(existing.tasks)) existing.tasks = []
      if (!Array.isArray(existing.deps)) existing.deps = []
      existing.seq = Math.max(Number(existing.seq) || 0, ...existing.tasks.map(task => Number(task.seq) || 0))
      return existing
    }
    const created = { label: '', seq: 0, tasks: [], createdAt: stamp(), updatedAt: stamp() }
    doc.sessions[sessionId] = created
    return created
  }

  /**
   * Read the board document, or a fresh empty one. Every conversation in this
   * workspace shares the file, but each conversation owns its own task list, so
   * the panel can switch between them.
   */
  async function load(agent, signal) {
    const { file } = await fileOf(agent, signal)
    const sessionId = String(agent?.id ?? 'unknown')
    const empty = { version: VERSION, updatedAt: stamp(), sessions: {} }
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      return { doc: empty, entry: entryOf(empty, sessionId), file, sessionId }
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      return { doc: empty, entry: entryOf(empty, sessionId), file, sessionId }
    }
    if (parsed === null || typeof parsed !== 'object') {
      return { doc: empty, entry: entryOf(empty, sessionId), file, sessionId }
    }
    // Version 1 kept a single flat list; move it under the conversation that
    // opens the file first, so no card is lost on upgrade.
    let migrated = false
    if (!parsed.sessions || typeof parsed.sessions !== 'object') {
      const legacy = Array.isArray(parsed.tasks) ? parsed.tasks : []
      parsed = { version: VERSION, updatedAt: parsed.updatedAt ?? stamp(), sessions: { [sessionId]: { label: '', seq: parsed.seq ?? 0, tasks: legacy } } }
      migrated = true
    }
    const doc = { version: VERSION, updatedAt: parsed.updatedAt ?? stamp(), sessions: parsed.sessions }
    const entry = entryOf(doc, sessionId)
    for (const slice of Object.values(doc.sessions)) {
      if (slice === null || typeof slice !== 'object') continue
      if (!Array.isArray(slice.tasks)) slice.tasks = []
      slice.tasks = slice.tasks.map(task => ({
        ...task,
        steps: Array.isArray(task.steps) ? task.steps : [],
        deps: Array.isArray(task.deps) ? task.deps : [],
      }))
    }
    return { doc, entry, file, sessionId, migrated }
  }

  /** Write the board atomically, so a reader never sees half a document. */
  async function save(doc, file) {
    doc.updatedAt = stamp()
    await mkdir(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify(doc, null, 2), 'utf8')
    await rename(temporary, file)
    return file
  }

  return { load, save }
}

/**
 * Apply the `task_board` tool's action to a loaded board.
 * @returns the one-line confirmation for the model.
 */
function mutate(board, args) {
  const action = String(args.action ?? 'list').trim().toLowerCase()
  switch (action) {
    case 'add': {
      if (!args.title) throw new Error('add 需要 title。')
      board.seq = (board.seq ?? 0) + 1
      const id = `t${board.seq}`
      board.tasks.push({
        id,
        seq: board.seq,
        title: line(args.title, 120),
        why: clip(args.why, 400),
        how: clip(args.how, 2000),
        accept: clip(args.accept, 400),
        priority: priority(args.priority),
        order: board.tasks.length * 10,
        status: STATUSES.has(args.status) ? args.status : 'todo',
        accepted: args.accepted === true,
        deps: Array.isArray(args.deps) ? args.deps.map(String) : [],
        steps: steps(args.steps),
        createdAt: stamp(),
        updatedAt: stamp(),
      })
      board.updatedAt = stamp()
      return `已建任务 ${id}：${line(args.title, 120)}`
    }
    case 'update': {
      const task = find(board, args.id)
      if (args.title !== undefined) task.title = line(args.title, 120)
      if (args.why !== undefined) task.why = clip(args.why, 400)
      if (args.how !== undefined) task.how = clip(args.how, 2000)
      if (args.accept !== undefined) task.accept = clip(args.accept, 400)
      if (args.priority !== undefined) task.priority = priority(args.priority)
      if (args.status !== undefined) {
        if (!STATUSES.has(args.status)) throw new Error(`status 只能是 ${[...STATUSES].join('/')}。`)
        task.status = args.status
        if (args.status === 'done') task.doneAt = stamp()
      }
      if (args.steps !== undefined) task.steps = steps(args.steps)
      if (args.deps !== undefined) task.deps = Array.isArray(args.deps) ? args.deps.map(String) : []
      task.updatedAt = stamp()
      return `已更新 ${task.id}：${task.title}`
    }
    case 'step': {
      const task = find(board, args.id)
      const index = Number(args.n)
      const item = task.steps.find(entry => entry.n === index)
      if (item === undefined) throw new Error(`${task.id} 没有第 ${args.n} 步。`)
      if (!STATUSES.has(args.status)) throw new Error(`status 只能是 ${[...STATUSES].join('/')}。`)
      item.status = args.status
      task.updatedAt = stamp()
      return `${task.id} 第 ${index} 步 → ${args.status}`
    }
    case 'order':
    case 'reorder': {
      const order = Array.isArray(args.order) ? args.order.map(String) : []
      if (order.length === 0) throw new Error('reorder 需要 order: [id, ...]。')
      order.forEach((id, index) => {
        const task = find(board, id)
        task.order = index * 10
      })
      return `已重排：${order.join(' → ')}`
    }
    case 'done':
    case 'start':
    case 'accept':
    case 'block': {
      const task = find(board, args.id)
      // 确认只改「已确认」标记，不动进度：一张已完成的卡确认后仍然是完成，
      // 一张待办的卡确认后仍然是待办（确认的是这张卡的做法，不是工作本身）。
      const map = { done: 'done', start: 'doing', block: 'blocked' }
      if (action !== 'accept') task.status = map[action]
      if (action === 'done') {
        task.doneAt = stamp()
        // A finished card has no unfinished steps: keep the progress honest.
        for (const item of task.steps) item.status = 'done'
      }
      if (action === 'accept') {
        task.accepted = true
        if (task.status === 'blocked') task.status = 'todo'
      }
      task.updatedAt = stamp()
      if (action === 'done') {
        return `${task.id} → done${task.accepted ? '（已确认）' : ''}。下一步：把这轮已经用完的对话折叠成摘要（compress），省上下文再开下一张卡。`
      }
      return `${task.id} → ${task.status}${task.accepted ? '（已确认）' : ''}`
    }
    case 'clear_done': {
      const before = board.tasks.length
      board.tasks = board.tasks.filter(task => task.status !== 'done')
      return `已收起 ${before - board.tasks.length} 张已完成的任务卡。`
    }
    case 'move': {
      const direction = String(args.dir ?? 'up').toLowerCase() === 'down' ? 1 : -1
      const list = sorted(board.tasks)
      const index = list.findIndex(task => task.id === String(args.id ?? '').trim())
      if (index < 0) throw new Error(`没有编号为「${args.id}」的任务；先 /task 看一遍编号。`)
      const target = index + direction
      if (target < 0 || target >= list.length) {
        return `${list[index].id} 已经在最${direction > 0 ? '后' : '前'}了。`
      }
      const left = list[index]
      const right = list[target]
      if (bucket(left) !== bucket(right)) {
        return `${left.id} 已经在「${bucket(left) < bucket(right) ? '更靠前' : '更靠后'}」的分组里，只能在同一分组内调顺序。`
      }
      const order = left.order ?? 0
      left.order = right.order ?? 0
      right.order = order
      left.updatedAt = stamp()
      right.updatedAt = stamp()
      return `${left.id} 与 ${right.id} 交换了顺序。`
    }
    case 'clear': {
      board.tasks = []
      board.seq = 0
      return '任务栏已清空。'
    }
    case 'list':
    case 'show':
      return ''
    default:
      throw new Error(`未知动作「${action}」；可用：add/update/step/reorder/move/done/start/accept/block/list/clear/clear_done。`)
  }
}

/**
 * Compile the author-facing flat parameter map into the wire JSON Schema that a
 * model API actually accepts.
 *
 * `ctx.tools.register({ parameters })` stores `parameters` verbatim and the LLM
 * transport forwards it unchanged (`input_schema: tool.parameters`), so a flat
 * map of property specs would reach the provider as the schema ROOT. Lax
 * providers ignore that; a strict validator reads the property names as JSON
 * Schema keywords and rejects e.g. `"title": { "type": "string", ... }` with
 * `at '/title': {...} is not of type "string"`. `defineTool()` would have
 * compiled the map (see `parameterSchemaSpecToJsonSchema`); this plugin
 * registers a plain definition, so it compiles the map here.
 * @param spec - per-property parameter definitions, `required: true` inline.
 * @returns An object-rooted JSON Schema with the required list hoisted.
 */
export function wireParameters(spec) {
  const properties = {}
  const required = []
  for (const [key, value] of Object.entries(spec)) {
    const { required: isRequired, ...rest } = value
    if (isRequired === true) required.push(key)
    properties[key] = rest
  }
  return { type: 'object', properties, ...required.length > 0 ? { required } : {} }
}

/** The board tool's parameter spec. */
export const PARAMETERS = {
  action: { type: 'string', required: true, description: 'add | update | step | reorder | move | done | start | accept | block | list | clear | clear_done' },
  id: { type: 'string', description: '任务 id，例如 t3（也可写序号 3）' },
  title: { type: 'string', description: '任务标题，一句话' },
  why: { type: 'string', description: '为什么要做这件事' },
  how: { type: 'string', description: '详细怎么做，可多行；老师要照着做的操作说明写这里' },
  accept: { type: 'string', description: '完成判据：怎样算做完，必须可判定' },
  priority: { type: 'number', description: '0 最高 … 3 最低，默认 2' },
  status: { type: 'string', description: 'todo | doing | blocked | done' },
  steps: { type: 'array', description: '分步数组：字符串，或 {text, how, status}', items: { type: 'string' } },
  deps: { type: 'array', description: '依赖的任务 id', items: { type: 'string' } },
  order: { type: 'array', description: 'reorder 用的任务 id 顺序', items: { type: 'string' } },
  dir: { type: 'string', description: 'move 动作：up 或 down' },
  n: { type: 'number', description: 'step 动作：第几步（从 1 开始）' },
  detail: { type: 'boolean', description: 'list 时输出完整说明' },
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'message', 'board', 'count'],
  properties: {
    ok: { type: 'boolean' },
    message: { type: 'string' },
    board: { type: 'string' },
    count: { type: 'number' },
  },
}

const PROMPT_TEXT = [
  '## 任务栏（task_board）',
  '这个会话有一个侧边栏任务栏，老师能直接看到、确认、排序。任务按对话分开存：这个对话的卡只出现在这个对话，老师在面板里可以切到别的对话看那边的任务。',
  '当你要做需要三步以上的工作时，第一件事是调用 `task_board` 建任务卡：每张卡写清 title（做什么）、why（为什么）、how（老师要照着做的步骤，或你要执行的步骤）、accept（完成判据，可判定）、steps（分步）。',
  '每完成一步用 `task_board action=step` 更新，整项完成后立刻 `task_board action=done`。计划变了就 `update` 改卡，不要只在正文里改口。',
  '标记完成后立刻用 `compress` 把这个任务过程里已经消费掉的对话折叠成一段摘要（只写结论、文件路径、命令、踩过的坑和没做完的事），再继续下一张卡；不要折叠还没完成的需求和当前正在看的文件内容。',
  '看板上必须始终留着「接下来要做的卡」：全部卡片都完成时，立刻为下一步建新卡（或问老师下一步做什么），不要让老师打开面板只看到一堆已完成的卡。',
  '不要在回复里重复整份任务清单——只说这一轮动了哪张卡。',
].join('\n')

/**
 * Register the store, the tool, the command and the prompt hint.
 * @param ctx - host plugin context.
 */
export function apply(ctx) {
  const start = (scope) => {
    const store = createStore(scope)
    try {
      scope.effect(() => scope.systemPrompt.section({
        name: 'task-board',
        order: 1250,
        text: PROMPT_TEXT,
      }), 'taskboard.prompt')
    } catch (error) {
      console.error('[taskboard] prompt section failed', error)
    }

    try {
      scope.effect(() => scope.tools.register({
        name: 'task_board',
        description: '维护侧边栏任务栏。每个对话有自己的任务列表，面板里可以按对话切换查看；建卡、分步、排序、标记完成都走这里。多步骤工作开始时先用它建卡，每完成一步或一项立即更新，不要只在正文里叙述计划。',
        parameters: wireParameters(PARAMETERS),
        output: {
          schema: OUTPUT_SCHEMA,
          render: (_args, value) => [{ type: 'text', text: (value.message ? value.message + '\n\n' : '') + value.board }],
        },
        async execute(args, exec) {
          const agent = exec.agent
          if (agent === undefined) throw new Error('task_board 只能在会话内调用。')
          const { doc, entry, file, migrated } = await store.load(agent, exec.signal)
          if (migrated) await store.save(doc, file)
          try {
            const message = mutate(entry, args ?? {})
            if (message !== '') await store.save(doc, file)
            const others = Object.entries(doc.sessions)
              .filter(([id]) => id !== String(agent.id))
              .reduce((sum, [, slice]) => sum + (Array.isArray(slice.tasks) ? slice.tasks.length : 0), 0)
            const tail = others > 0 ? `\n（其他对话里还有 ${others} 张卡，侧边栏面板可以切过去看）` : ''
            return { ok: true, message, board: render(entry, args?.detail === true) + tail, count: entry.tasks.length }
          } catch (error) {
            return {
              ok: false,
              message: error instanceof Error ? error.message : String(error),
              board: render(entry, false),
              count: entry.tasks.length,
            }
          }
        },
      }), 'taskboard.tool')
    } catch (error) {
      console.error('[taskboard] tool registration failed', error)
    }

    try {
      scope.effect(() => scope.commands.register({
        definitionId: '@local/dsh-taskboard',
        name: 'task',
        description: '查看或推进当前会话的任务栏',
        input: { hint: '[list|start|done|accept|block|next|up|down|clear|clear-done] [<id>]', attachments: false },
        async handler(invocation) {
          const agent = invocation.agent
          if (agent === undefined) return { kind: 'error', text: '任务栏需要一个会话。' }
          const raw = String(invocation.rawInput ?? '').trim()
          const [verb = 'list', argument] = raw.split(/\s+/)
          try {
            const { doc, entry, file, migrated } = await store.load(agent)
            if (migrated) await store.save(doc, file)
            const action = verb === 'list' || verb === '' ? 'list' : verb
            if (action === 'next') {
              const task = nextTask(entry)
              return {
                kind: 'success',
                text: task === undefined ? '没有待办任务了。' : `${task.id} ${task.title}${task.how ? `\n${task.how}` : ''}`,
              }
            }
            if (action === 'list') return { kind: 'success', text: render(entry, true) }
            if (!['start', 'done', 'accept', 'block', 'clear', 'clear-done', 'clear_done', 'up', 'down'].includes(action)) {
              return { kind: 'error', text: `未知命令「${verb}」。\n${USAGE}` }
            }
            const message = mutate(entry, action === 'up' || action === 'down'
              ? { action: 'move', id: argument, dir: action }
              : { action: action === 'clear-done' ? 'clear_done' : action, id: argument })
            await store.save(doc, file)
            return { kind: 'success', text: `${message}\n\n${render(entry)}` }
          } catch (error) {
            return { kind: 'error', text: String(error?.message ?? error) }
          }
        },
      }), 'taskboard.command')
    } catch (error) {
      console.error('[taskboard] command registration failed', error)
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools', 'commands', 'systemPrompt', 'workingDirectory'], (scope) => start(scope))
  } else {
    start(ctx)
  }
}

export const name = 'dsh-taskboard'



