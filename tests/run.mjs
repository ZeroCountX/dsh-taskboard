/**
 * Acceptance tests for the task board plugin.
 *
 * Run with plain node (no DSH needed):
 *
 *   node tests/run.mjs            # quiet, prints failures and a summary
 *   node tests/run.mjs --verbose  # also prints every passing check
 *
 * Exit code 0 means every check passed. The suite covers the host half
 * (`index.js`) end to end and statically checks the client bundle
 * (`client.js`, locale files, manifest) because the client is React code that
 * only runs inside DSH's web shell.
 */
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

const VERBOSE = process.argv.includes('--verbose')
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

let passed = 0
let failed = 0
const failures = []

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    if (VERBOSE) console.log(`  ok   ${name}`)
    return
  }
  failed += 1
  const message = detail === undefined ? name : `${name} — ${detail}`
  failures.push(message)
  console.log(`  FAIL ${message}`)
}

function equal(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  check(name, ok, ok ? undefined : `got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`)
}

function group(title) {
  console.log(`\n${title}`)
}

/** A stand-in for the DSH host plugin context. */
function makeContext(cwd) {
  const tools = new Map()
  const commands = new Map()
  const sections = new Map()
  const ctx = {
    tools: { register: (tool) => tools.set(tool.name, tool) },
    commands: { register: (command) => commands.set(command.name, command) },
    systemPrompt: { section: (section) => sections.set(section.name, section) },
    workingDirectory: { ensure: async () => cwd },
    effect: (fn) => {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  }
  ctx.inject = (_names, callback) => callback(ctx)
  return { ctx, tools, commands, sections }
}

/** Load a fresh copy of the host module (bypasses the ESM cache). */
async function loadHost(tag) {
  const url = `${pathToFileURL(join(ROOT, 'index.js')).href}?t=${tag}`
  return import(url)
}

const AGENT = (id) => ({ id, session: { header: {} } })
const EXEC = (agent) => ({ agent, signal: undefined })

async function runTool(tool, args, agent) {
  return tool.execute(args, EXEC(agent))
}

async function boardFile(cwd) {
  return readFile(join(cwd, '.dsh-taskboard', 'board.json'), 'utf8')
}

async function main() {
  group('manifest and static client checks')
  const manifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
  equal('package name', manifest.name, '@local/dsh-taskboard')
  check('manifest declares the bundle patch', manifest.dsh?.bundle?.patch === './cordis.patch.yml')
  check('manifest declares a web client bundle', manifest.dsh?.client?.platform === 'web')
  check('entry point exists', await exists(join(ROOT, 'index.js')))
  check('client bundle exists', await exists(join(ROOT, 'client.js')))
  check('icon exists', await exists(join(ROOT, 'icon.svg')))
  check('cordis patch exists', await exists(join(ROOT, 'cordis.patch.yml')))
  check('detail doc exists', await exists(join(ROOT, 'docs', 'DETAIL.md')))

  const clientSource = await readFile(join(ROOT, 'client.js'), 'utf8')
  let parsed = true
  try {
    new vm.Script(clientSource)
  } catch (error) {
    parsed = false
    check('client.js parses', false, error.message)
  }
  if (parsed) check('client.js parses', true)
  check('client registers through the module loader', clientSource.includes('__ModuleLoader__'))

  const zh = JSON.parse(await readFile(join(ROOT, 'locale', 'zh.json'), 'utf8'))
  const en = JSON.parse(await readFile(join(ROOT, 'locale', 'en.json'), 'utf8'))
  check('zh locale carries meta.title', typeof zh.meta?.title === 'string')
  check('en locale carries meta.title', typeof en.meta?.title === 'string')

  group('bundle i18n dictionary')
  const dictKeys = [...clientSource.matchAll(/^\s*'([a-z][\w.]*)':/gm)].map((match) => match[1])
  const used = [...clientSource.matchAll(/\bt\('([\w.]+)'\)/g)].map((match) => match[1])
  const zhBlock = sliceBlock(clientSource, 'const ZH = {', 'const EN = {')
  const enBlock = sliceBlock(clientSource, 'const EN = {', 'const NS =')
  const zhKeys = [...zhBlock.matchAll(/^\s*'([\w.]+)':/gm)].map((m) => m[1])
  const enKeys = [...enBlock.matchAll(/^\s*'([\w.]+)':/gm)].map((m) => m[1])
  const missingZh = used.filter((key) => !zhKeys.includes(key))
  const missingEn = used.filter((key) => !enKeys.includes(key))
  check('every t() key exists in the Chinese dictionary', missingZh.length === 0, missingZh.join(', '))
  check('every t() key exists in the English dictionary', missingEn.length === 0, missingEn.join(', '))
  check('the two dictionaries have the same keys', JSON.stringify([...zhKeys].sort()) === JSON.stringify([...enKeys].sort()))
  check('dictionary is non-trivial', dictKeys.length >= 8)

  group('host registration')
  const work = await mkdtemp(join(tmpdir(), 'taskboard-'))
  const { ctx, tools, commands, sections } = makeContext(work)
  const host = await loadHost('first')
  host.apply(ctx)
  check('registers the task_board tool', tools.has('task_board'))
  check('registers the /task command', commands.has('task'))
  check('registers the prompt section', sections.has('task-board'))
  const tool = tools.get('task_board')
  check('tool declares an output schema', tool.output?.schema?.required?.includes('board'))

  const sessionA = AGENT('session-a')
  const sessionB = AGENT('session-b')

  group('board lifecycle')
  const first = await runTool(tool, { action: 'add', title: '第一个任务', why: '验证建卡', accept: '卡片出现', steps: ['一', '二'] }, sessionA)
  check('add returns ok', first.ok === true)
  check('add numbers the card t1', first.board.includes('t1 第一个任务'))
  await runTool(tool, { action: 'add', title: '第二个任务', priority: 0, steps: ['甲'] }, sessionA)
  const third = await runTool(tool, { action: 'add', title: '第三个任务', deps: ['t1'] }, sessionA)
  equal('three cards counted', third.count, 3)

  const stored = JSON.parse(await boardFile(work))
  equal('board file version', stored.version, 2)
  check('board file is keyed per conversation', Object.keys(stored.sessions).length === 1 && !!stored.sessions['session-a'])
  equal('stored tasks', stored.sessions['session-a'].tasks.length, 3)

  const started = await runTool(tool, { action: 'start', id: 't1' }, sessionA)
  check('start puts the card in progress', started.board.includes('t1 第一个任务'))
  const stepped = await runTool(tool, { action: 'step', id: 't1', n: 1, status: 'done' }, sessionA)
  check('step reports the step', stepped.message.includes('第 1 步'))
  const finished = await runTool(tool, { action: 'done', id: 't1' }, sessionA)
  check('done completes every step', finished.board.includes('t1 第一个任务'))
  const afterDone = JSON.parse(await boardFile(work))
  const t1 = afterDone.sessions['session-a'].tasks.find((task) => task.id === 't1')
  equal('done sets the card status', t1.status, 'done')
  equal('done marks all steps', t1.steps.map((step) => step.status), ['done', 'done'])
  check('done carries the compress reminder', finished.message.includes('compress'))

  const accepted = await runTool(tool, { action: 'accept', id: 't1' }, sessionA)
  const afterAccept = JSON.parse(await boardFile(work))
  const t1b = afterAccept.sessions['session-a'].tasks.find((task) => task.id === 't1')
  equal('accept keeps the card done', t1b.status, 'done')
  check('accept records the nod', t1b.accepted === true, 'accepted flag missing')
  check('accept answers', accepted.ok === true)

  group('ordering and moves')
  const moved = await runTool(tool, { action: 'move', id: 't3', dir: 'up' }, sessionA)
  check('move answers', moved.ok === true)
  const edge = await runTool(tool, { action: 'move', id: 't3', dir: 'up' }, sessionA)
  check('move refuses at the top of its bucket', String(edge.message).includes('最前'))
  const blockedMove = await runTool(tool, { action: 'move', id: 't1', dir: 'up' }, sessionA)
  check('move refuses across buckets', String(blockedMove.message).includes('分组') || String(blockedMove.message).includes('只能'))
  const reorder = await runTool(tool, { action: 'reorder', order: ['t2', 't3', 't1'] }, sessionA)
  check('reorder answers', reorder.ok === true)
  const emptyReorder = await runTool(tool, { action: 'reorder', order: [] }, sessionA)
  check('reorder needs a list', String(emptyReorder.message).includes('order'))

  group('next task and dependencies')
  const next = await runTool(tool, { action: 'next' }, sessionA)
  check('next proposes a card', next.board.length > 0)
  check('next prefers the highest priority ready card', next.board.includes('第二个任务'), next.board)
  await runTool(tool, { action: 'done', id: 't2' }, sessionA)
  const nextAfter = await runTool(tool, { action: 'next' }, sessionA)
  check('next moves on once the priority card is done', nextAfter.board.includes('第三个任务'), nextAfter.board)
  const gated = await runTool(tool, { action: 'add', title: '等待前置任务', deps: ['t99'] }, sessionA)
  check('a card with an unfinished dependency is still accepted', gated.ok === true)
  const nextGated = await runTool(tool, { action: 'next' }, sessionA)
  check('next never proposes a card whose dependency is missing', String(nextGated.message).includes('等待前置任务') === false, nextGated.message)
  const blocked = await runTool(tool, { action: 'block', id: 't3' }, sessionA)
  check('block marks a card stalled', blocked.ok === true)
  const afterBlock = JSON.parse(await boardFile(work))
  equal('blocked card status', afterBlock.sessions['session-a'].tasks.find((task) => task.id === 't3').status, 'blocked')

  group('error handling')
  const unknown = await runTool(tool, { action: 'bogus' }, sessionA)
  check('unknown action is rejected', String(unknown.message).includes('未知动作'))
  const missing = await runTool(tool, { action: 'done', id: 't99' }, sessionA)
  check('missing card is rejected', String(missing.message).includes('t99'))
  const badStep = await runTool(tool, { action: 'step', id: 't2', n: 9, status: 'done' }, sessionA)
  check('missing step is rejected', String(badStep.message).includes('第 9 步'))
  const badStatus = await runTool(tool, { action: 'step', id: 't2', n: 1, status: 'nope' }, sessionA)
  check('unknown step status is rejected', String(badStatus.message).includes('status'))
  const noTitle = await runTool(tool, { action: 'add' }, sessionA)
  check('add without a title is rejected', String(noTitle.message).includes('标题') || String(noTitle.message).includes('title'))

  group('per-conversation isolation')
  const other = await runTool(tool, { action: 'add', title: '别的对话的任务' }, sessionB)
  equal('the other conversation counts its own card', other.count, 1)
  const seenFromA = await runTool(tool, { action: 'list' }, sessionA)
  check('a conversation only counts its own cards', seenFromA.count === 4, `count=${seenFromA.count}`)
  check('a conversation is told about the others', seenFromA.board.includes('其他对话'))
  const seenFromB = await runTool(tool, { action: 'list' }, sessionB)
  check('the other conversation sees its own card', seenFromB.board.includes('别的对话的任务'))
  check('the other conversation does not see this one', seenFromB.board.includes('第一个任务') === false)

  group('command surface')
  const command = commands.get('task')
  const runCommand = (rawInput) => command.handler({ rawInput, agent: sessionA, attachments: [] })
  const listed = await runCommand('')
  check('/task lists the board', listed.kind === 'success' && listed.text.includes('第一个任务'))
  const nextCommand = await runCommand('next')
  check('/task next answers', nextCommand.kind === 'success')
  const startCommand = await runCommand('start t3')
  check('/task start works', startCommand.kind === 'success' && startCommand.text.includes('t3'))
  const unknownCommand = await runCommand('bogus')
  check('/task rejects unknown verbs', unknownCommand.kind === 'error')
  const clearDone = await runCommand('clear-done')
  check('/task clear-done works', clearDone.kind === 'success')

  group('persistence and recovery')
  const second = makeContext(work)
  const hostAgain = await loadHost('second')
  hostAgain.apply(second.ctx)
  const reloaded = await runTool(second.tools.get('task_board'), { action: 'list' }, sessionA)
  check('a fresh host instance reads the same board', reloaded.ok === true && reloaded.board.includes('第三个任务'), reloaded.board)
  check('board file left no temp files behind', (await readdir(join(work, '.dsh-taskboard'))).every((entry) => !entry.endsWith('.tmp')))

  const corrupt = await mkdtemp(join(tmpdir(), 'taskboard-corrupt-'))
  await mkdir(join(corrupt, '.dsh-taskboard'), { recursive: true })
  await writeFile(join(corrupt, '.dsh-taskboard', 'board.json'), '{ this is not json', 'utf8')
  const corruptCtx = makeContext(corrupt)
  const corruptHost = await loadHost('corrupt')
  corruptHost.apply(corruptCtx.ctx)
  const recovered = await runTool(corruptCtx.tools.get('task_board'), { action: 'add', title: '坏文件之后' }, sessionA)
  check('a corrupt board recovers instead of crashing', recovered.ok === true)
  check('recovered board is valid json', JSON.parse(await boardFile(corrupt)).version === 2)

  const legacy = await mkdtemp(join(tmpdir(), 'taskboard-legacy-'))
  await mkdir(join(legacy, '.dsh-taskboard'), { recursive: true })
  await writeFile(join(legacy, '.dsh-taskboard', 'board.json'), JSON.stringify({
    version: 1,
    seq: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    tasks: [{ id: 't1', seq: 1, title: '旧版卡片', status: 'todo', steps: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }],
  }), 'utf8')
  const legacyCtx = makeContext(legacy)
  const legacyHost = await loadHost('legacy')
  legacyHost.apply(legacyCtx.ctx)
  const migrated = await runTool(legacyCtx.tools.get('task_board'), { action: 'list' }, sessionA)
  check('a version 1 board is migrated', migrated.board.includes('旧版卡片'))
  const migratedFile = JSON.parse(await boardFile(legacy))
  check('migrated board is rewritten as version 2', migratedFile.version === 2 && !!migratedFile.sessions['session-a'])

  await rm(work, { recursive: true, force: true })
  await rm(corrupt, { recursive: true, force: true })
  await rm(legacy, { recursive: true, force: true })

  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} — ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    console.log('\nFailures:')
    for (const failure of failures) console.log(`  - ${failure}`)
    process.exitCode = 1
  }
}

function sliceBlock(source, from, to) {
  const start = source.indexOf(from)
  const end = to === undefined ? source.length : source.indexOf(to, start)
  return start === -1 ? '' : source.slice(start, end === -1 ? source.length : end)
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

await main()
