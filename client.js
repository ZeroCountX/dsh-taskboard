/**
 * Task board — client half.
 *
 * Registers one right-sidebar page tab (`kind: 'tasks'`) and renders the board
 * the host wrote to `<workspace>/.dsh-taskboard/board.json` — one board shared by
 * every conversation in this workspace, so the tab is usable on every page. The
 * panel is read-only by design: every button runs a `/task ...` line through the
 * Client-callable Host command entry point, so a click and a tool call share one
 * writer and one code path.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-taskboard',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dshTaskboard'
    const KIND = 'tasks'
    const TAB_ID = '@local/dsh-taskboard'
    const BOARD_PATH = '.dsh-taskboard/board.json'
    const POLL_MS = 2000

    const ZH = {
      'board.title': '任务栏',
      'board.loading': '读取任务栏…',
      'board.empty': '还没有任务。',
      'board.emptyHint': '在对话里说「把这轮要做的事列到任务栏」，任务卡就会出现在这里。',
      'board.error': '读取任务栏失败：',
      'board.retry': '重试',
      'board.confirm': '确认',
      'board.start': '开始',
      'board.done': '完成',
      'board.why': '为什么',
      'board.how': '怎么做',
      'board.accept': '完成判据',
      'board.steps': '步骤',
      'board.next': '下一个',
      'board.allDone': '全部完成',
      'board.pending': '待确认',
      'board.refresh': '刷新',
      'guide.title': '任务栏',
      'guide.description': '本对话的任务清单：确认、排序、逐项完成',
    }

    const EN = {
      'board.title': 'Tasks',
      'board.loading': 'Loading the board…',
      'board.empty': 'No tasks yet.',
      'board.emptyHint': 'Ask the model to put the work for this turn on the board.',
      'board.error': 'Could not read the board: ',
      'board.retry': 'Retry',
      'board.confirm': 'Confirm',
      'board.start': 'Start',
      'board.done': 'Done',
      'board.why': 'Why',
      'board.how': 'How',
      'board.accept': 'Done when',
      'board.steps': 'Steps',
      'board.next': 'Next',
      'board.allDone': 'All done',
      'board.pending': 'unconfirmed',
      'board.refresh': 'Refresh',
      'guide.title': 'Tasks',
      'guide.description': 'This conversation’s task list: confirm, order, finish',
    }

    const STATUS_TEXT = { todo: '待办', doing: '进行中', blocked: '卡住', done: '完成' }
    const STATUS_COLOR = {
      todo: 'var(--dsw-alias-text-secondary, rgba(128,128,128,0.9))',
      doing: 'var(--dsw-alias-accent, #3f8cff)',
      blocked: 'var(--dsw-alias-warn, #d98324)',
      done: 'var(--dsw-alias-success, #2ea36b)',
    }

    const S = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '12px',
        height: '100%',
        overflowY: 'auto',
        boxSizing: 'border-box',
        fontSize: '13px',
        lineHeight: 1.55,
        color: 'var(--dsw-alias-text-primary, inherit)',
      },
      header: { display: 'flex', alignItems: 'center', gap: '8px' },
      title: { fontWeight: 600, fontSize: '13px', flex: '1 1 auto' },
      pill: {
        fontSize: '11px',
        padding: '1px 7px',
        borderRadius: '999px',
        border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.35))',
        color: 'var(--dsw-alias-text-secondary, inherit)',
        whiteSpace: 'nowrap',
      },
      iconButton: {
        border: 'none',
        background: 'transparent',
        color: 'var(--dsw-alias-text-secondary, inherit)',
        cursor: 'pointer',
        fontSize: '12px',
        padding: '2px 4px',
      },
      card: {
        border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.28))',
        background: 'var(--dsw-alias-bg-elevated, rgba(128,128,128,0.07))',
        borderRadius: '8px',
        padding: '8px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      cardHead: { display: 'flex', alignItems: 'baseline', gap: '6px', cursor: 'pointer' },
      dot: { width: '7px', height: '7px', borderRadius: '999px', flex: '0 0 auto', transform: 'translateY(-1px)' },
      cardTitle: { flex: '1 1 auto', fontWeight: 500, overflowWrap: 'anywhere' },
      id: { fontSize: '11px', color: 'var(--dsw-alias-text-secondary, inherit)', fontVariantNumeric: 'tabular-nums' },
      meta: { fontSize: '11px', color: 'var(--dsw-alias-text-secondary, inherit)' },
      progressTrack: {
        height: '3px',
        borderRadius: '999px',
        background: 'var(--dsw-alias-border-subtle, rgba(128,128,128,0.25))',
        overflow: 'hidden',
        margin: '2px 0 4px',
      },
      progressFill: {
        height: '100%',
        borderRadius: '999px',
        background: 'var(--dsw-alias-accent, #4a7dff)',
        transition: 'width 200ms ease',
      },
      selectorRow: { display: 'flex', alignItems: 'center', gap: '6px', margin: '2px 0' },
      select: {
        flex: '1',
        minWidth: '0',
        fontSize: '12px',
        padding: '2px 4px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.35))',
        background: 'var(--dsw-alias-bg-secondary, transparent)',
        color: 'inherit',
      },
      section: {
        fontSize: '11px',
        letterSpacing: '0.04em',
        color: 'var(--dsw-alias-text-secondary, inherit)',
        margin: '6px 0 2px',
      },
      stepLine: { fontSize: '11px', display: 'flex', gap: '6px', alignItems: 'baseline', lineHeight: '1.5' },
      moveRow: { display: 'flex', gap: '2px', marginLeft: 'auto' },
      doneToggle: {
        fontSize: '11px',
        textAlign: 'left',
        padding: '4px 2px',
        border: 'none',
        background: 'transparent',
        color: 'var(--dsw-alias-text-secondary, inherit)',
        cursor: 'pointer',
      },
      body: { display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px' },
      label: { fontWeight: 600, marginRight: '4px', opacity: 0.8 },
      pre: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'inherit' },
      row: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
      button: {
        fontSize: '12px',
        padding: '2px 10px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.35))',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
      },
      primary: {
        fontSize: '12px',
        padding: '2px 10px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-accent, #3f8cff)',
        background: 'var(--dsw-alias-accent, #3f8cff)',
        color: '#fff',
        cursor: 'pointer',
      },
      empty: { color: 'var(--dsw-alias-text-secondary, inherit)', fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '6px' },
      next: {
        border: '1px dashed var(--dsw-alias-border-subtle, rgba(128,128,128,0.4))',
        borderRadius: '8px',
        padding: '6px 10px',
        fontSize: '12px',
      },
      error: { color: 'var(--dsw-alias-danger, #d9534f)', fontSize: '12px', overflowWrap: 'anywhere' },
    }

    /** Sorting bucket, mirroring the host. */
    function bucket(task) {
      if (task.status === 'doing') return 0
      if (task.status === 'todo') return 1
      if (task.status === 'blocked') return 2
      return 3
    }

    /** Board order, mirroring the host. */
    function sorted(tasks) {
      return [...tasks].sort((left, right) =>
        bucket(left) - bucket(right)
        || (left.priority ?? 2) - (right.priority ?? 2)
        || (left.order ?? 0) - (right.order ?? 0)
        || (left.seq ?? 0) - (right.seq ?? 0))
    }

    /** Whether a task waits on unfinished dependencies. */
    function blockedBy(task, tasks) {
      const deps = Array.isArray(task.deps) ? task.deps : []
      if (deps.length === 0) return []
      return deps.filter(id => !tasks.some(other => other.id === id && other.status === 'done'))
    }

    /** One task card. */
    function Card(props) {
      const { task, tasks, busy, onRun, onMove, readOnly } = props
      const [open, setOpen] = React.useState(false)
      const waiting = blockedBy(task, tasks)
      const steps = Array.isArray(task.steps) ? task.steps : []
      const doneSteps = steps.filter(item => item.status === 'done').length
      const meta = []
      if (!task.accepted) meta.push('待确认')
      if (steps.length > 0) meta.push(`${doneSteps}/${steps.length} 步`)
      if (waiting.length > 0) meta.push(`等 ${waiting.join('/')}`)
      return h('div', { style: S.card },
        h('div', { style: S.cardHead, onClick: () => setOpen(!open) },
          h('span', { style: { ...S.dot, background: STATUS_COLOR[task.status] ?? STATUS_COLOR.todo } }),
          h('span', { style: S.cardTitle }, task.title),
          h('span', { style: S.id }, task.id),
          meta.length > 0 ? h('span', { style: S.meta }, meta.join(' · ')) : null),
        !open && steps.length > 0
          ? h('div', { style: { margin: '2px 0 2px 13px' } },
            steps.slice(0, 3).map(item => h('div', { key: item.n, style: S.stepLine },
              h('span', { style: S.id }, item.status === 'done' ? '✓' : item.status === 'doing' ? '▶' : '○'),
              h('span', {
                style: { opacity: item.status === 'done' ? 0.55 : 1 },
              }, item.text))),
            steps.length > 3 ? h('div', { style: S.meta }, `还有 ${steps.length - 3} 步…`) : null)
          : null,
        open
          ? h('div', { style: S.body },
            task.why ? h('div', null, h('span', { style: S.label }, '为什么'), h('span', null, task.why)) : null,
            task.how ? h('div', null, h('span', { style: S.label }, '怎么做'), h('pre', { style: S.pre }, task.how)) : null,
            task.accept ? h('div', null, h('span', { style: S.label }, '完成判据'), h('span', null, task.accept)) : null,
            steps.length > 0
              ? h('div', null,
                h('span', { style: S.label }, '步骤'),
                h('ol', { style: { margin: '4px 0 0', paddingLeft: '18px' } },
                  steps.map(item => h('li', {
                    key: item.n,
                    style: { opacity: item.status === 'done' ? 0.55 : 1, textDecoration: item.status === 'done' ? 'line-through' : 'none' },
                  }, item.text, item.how ? h('div', { style: S.meta }, item.how) : null))))
              : null)
          : null,
        h('div', { style: S.row },
          !readOnly && !task.accepted && task.status !== 'done'
            ? h('button', { style: S.button, disabled: busy, onClick: () => onRun(`/task accept ${task.id}`) }, '确认')
            : null,
          !readOnly && (task.status === 'todo' || task.status === 'blocked')
            ? h('button', { style: S.button, disabled: busy, onClick: () => onRun(`/task start ${task.id}`) }, '开始')
            : null,
          !readOnly && task.status !== 'done'
            ? h('button', { style: S.primary, disabled: busy, onClick: () => onRun(`/task done ${task.id}`) }, '完成')
            : null,
          h('button', { style: S.button, onClick: () => setOpen(!open) }, open ? '收起' : '详情'),
          !readOnly && onMove !== undefined && task.status !== 'done'
            ? h('span', { style: S.moveRow },
              h('button', {
                style: S.iconButton,
                title: '往前挪一位',
                disabled: busy,
                onClick: () => onMove(task.id, 'up'),
              }, '▲'),
              h('button', {
                style: S.iconButton,
                title: '往后挪一位',
                disabled: busy,
                onClick: () => onMove(task.id, 'down'),
              }, '▼'))
            : null))
    }

    /** Keeps one broken card from blanking the whole pane. */
    class Boundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { message: null }
      }

      static getDerivedStateFromError(error) {
        return { message: String((error && error.message) || error) }
      }

      render() {
        if (this.state.message !== null) {
          return h('div', { style: S.error }, `面板渲染出错：${this.state.message}`)
        }
        return this.props.children
      }
    }

    /** Last failure of the automatic tab open, shown in the pane so it can be reported. */

    /** The board panel. */
    function Board(props) {
      const readBoard = props.readBoard
      const runTask = props.runTask
      const [state, setState] = React.useState({ phase: 'loading' })
      const [busy, setBusy] = React.useState(false)
      const alive = React.useRef(true)

      const load = React.useCallback(async () => {
        try {
          const doc = await readBoard()
          if (alive.current) setState({ phase: 'ready', doc })
        } catch (error) {
          if (alive.current) setState({ phase: 'error', message: String((error && error.message) || error) })
        }
      }, [readBoard])

      React.useEffect(() => {
        alive.current = true
        void load()
        const timer = setInterval(() => { void load() }, POLL_MS)
        return () => {
          alive.current = false
          clearInterval(timer)
        }
      }, [load])

      const run = React.useCallback(async (line) => {
        setBusy(true)
        setState(prev => ({ ...prev, notice: null }))
        try {
          const outcome = await runTask(line)
          let notice = null
          if (outcome && outcome.ok === false) {
            const code = (outcome.error && outcome.error.code) || 'error'
            const message = (outcome.error && outcome.error.message) || ''
            notice = `操作被拒绝（${code}）：${message}`
          } else if (outcome && outcome.ok === true && outcome.value === undefined) {
            notice = `宿主没有名为这条的命令，或语法不对：${line}`
          }
          if (alive.current && notice) setState(prev => ({ ...prev, notice }))
          await load()
        } catch (error) {
          if (alive.current) setState(prev => ({ ...prev, notice: String((error && error.message) || error) }))
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [runTask, load])

      const doc = state.phase === 'ready' ? state.doc : null
      const currentSession = props.sessionId
      const sessions = doc === null
        ? {}
        : (doc.sessions !== null && typeof doc.sessions === 'object'
          ? doc.sessions
          : (Array.isArray(doc.tasks) ? { [currentSession]: { label: '', tasks: doc.tasks } } : {}))
      const options = Object.entries(sessions)
        .map(([id, slice]) => ({
          id,
          count: Array.isArray(slice.tasks) ? slice.tasks.length : 0,
          at: String(slice.updatedAt ?? ''),
          label: String(slice.label ?? ''),
        }))
        .sort((left, right) => {
          if (left.id === currentSession) return -1
          if (right.id === currentSession) return 1
          if (left.at === right.at) return 0
          return left.at < right.at ? 1 : -1
        })
      const [picked, setPicked] = React.useState(null)
      const selected = picked !== null && sessions[picked] !== undefined ? picked : currentSession
      const slice = sessions[selected] ?? { tasks: [] }
      const tasks = Array.isArray(slice.tasks) ? slice.tasks : []
      const mine = selected === currentSession
      const list = sorted(tasks)
      const done = list.filter(task => task.status === 'done').length
      const next = list.find(task => task.status !== 'done' && blockedBy(task, tasks).length === 0)
      const [showDone, setShowDone] = React.useState(false)
      const active = list.filter(task => task.status !== 'done')
      const finished = list.filter(task => task.status === 'done')
      const onMove = React.useCallback((id, dir) => { void run(`/task ${dir} ${id}`) }, [run])

      return h('div', { style: S.root },
        h(Boundary, null,
          h('div', { style: S.header },
          h('span', { style: S.title }, '任务栏'),
          list.length > 0
            ? h('span', { style: S.pill }, `${done}/${list.length}`)
            : null,
          h('button', { style: S.iconButton, title: '刷新', onClick: () => { void load() } }, '刷新'),
          finished.length > 0
            ? h('button', {
              style: S.iconButton,
              title: '把已完成的卡片从看板上移除（移除后不在看板里保留，历史请看对话记录）',
              onClick: () => { void run('/task clear-done') },
            }, '收起已完成')
            : null),

        list.length > 0
          ? h('div', { style: S.progressTrack },
            h('div', {
              style: { ...S.progressFill, width: `${Math.round((done / list.length) * 100)}%` },
            }))
          : null,

        options.length > 0
          ? h('div', { style: S.selectorRow },
            h('span', { style: S.label }, '对话'),
            h('select', {
              style: S.select,
              value: selected,
              onChange: (event) => setPicked(event.target.value),
            }, options.map(option => h('option', { key: option.id, value: option.id },
              `${option.id === currentSession ? '当前对话' : (option.label || '对话 ' + String(option.id).slice(-6))} · ${option.count} 张`))))
          : null,

        !mine
          ? h('div', { style: S.meta }, '这是别的对话里的任务，这里只能看；要推进它，请切到那个对话。')
          : null,

        state.phase === 'error'
          ? h('div', { style: S.error }, `读取任务栏失败：${state.message}`)
          : null,

        state.notice
          ? h('div', { style: S.error }, state.notice)
          : null,

        state.phase === 'loading'
          ? h('div', { style: S.empty }, '读取任务栏…')
          : null,


        state.phase === 'ready' && list.length === 0
          ? h('div', { style: S.empty },
            h('div', null, t('board.empty')),
            h('div', null, t('board.emptyHint')))
          : null,

        next
          ? h('div', { style: S.next },
            h('span', { style: S.label }, '下一个'),
            `${next.title}（${next.id}）`)
          : null,

        active.length > 0
          ? h('div', { style: S.section }, '接下来')
          : null,

        active.map(task => h(Card, {
          key: task.id,
          task,
          tasks,
          busy,
          readOnly: !mine,
          onMove,
          onRun: (line) => { void run(line) },
        })),

        finished.length > 0
          ? h('button', {
            style: S.doneToggle,
            onClick: () => setShowDone(value => !value),
          }, `${showDone ? '收起' : '展开'}已完成 ${finished.length} 项`)
          : null,

        showDone
          ? finished.map(task => h(Card, {
            key: task.id,
            task,
            tasks,
            busy,
            readOnly: !mine,
            onMove,
            onRun: (line) => { void run(line) },
          }))
          : null,

        list.length > 0 && done === list.length
          ? h('div', { style: S.meta }, '全部完成。可以让我把这一轮收尾了。')
          : null))
    }

    /** Read the board file as text, or null when it does not exist yet. */
    function textOf(value) {
      if (value === null || value === undefined) return null
      if (typeof value === 'string') return value
      if (typeof value.text === 'string') return value.text
      if (value.value && typeof value.value.text === 'string') return value.value.text
      if (typeof value.content === 'string') return value.content
      return null
    }

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'remote', 'remote.workspaceFiles', 'remote.commands'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'taskboard:dictionaries')

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: KIND,
          keepMounted: true,
          multiple: false,
          title: () => ZH['board.title'],
          guide: [{
            id: 'board',
            order: 20,
            title: () => ZH['guide.title'],
            description: () => ZH['guide.description'],
          }],
        }), 'taskboard:tab type')

        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          locale: NS,
          inject: (sessionId) => {
            const path = BOARD_PATH
            return {
              sessionId,
              readBoard: async () => {
                let result
                try {
                  result = await ctx.remote.workspaceFiles.read(sessionId, path, {})
                } catch (error) {
                  const message = String((error && error.message) || error)
                  if (/not.?found|ENOENT|no such file|不存在/i.test(message)) return null
                  throw error
                }
                const text = textOf(result)
                if (result && result.ok === false) {
                  const code = (result.error && result.error.code) || 'error'
                  const message = (result.error && result.error.message) || ''
                  throw new Error(`读取被拒（${code}）：${message}`)
                }
                if (text === null || text === '') return null
                try {
                  return JSON.parse(text)
                } catch {
                  return null
                }
              },
              runTask: (line) => ctx.remote.commands.execute(sessionId, line, []),
            }
          },
        }, Board), 'taskboard:tab body')
      },
    }
  },
})





