/**
 * Publish this checkout to GitHub through the REST API.
 *
 * Why not `git push`: on this machine `github.com:443` is unreachable from
 * native clients (DNS resolves to an unrelated address and TLS is reset),
 * while `api.github.com` answers normally. So the publisher recreates the
 * committed tree with the Git Data API instead of speaking git protocol.
 *
 * Usage:
 *   1) put a token in `.publish-token` (one line, no quotes), or set GH_TOKEN
 *   2) node tools/publish.mjs --repo dsh-taskboard
 *
 * Options:
 *   --repo <name>        repository name (default: dsh-taskboard)
 *   --owner <login>      owner; defaults to the token's own account
 *   --private            create a private repository
 *   --description <text> repository description
 *   --dry-run            show what would be uploaded, touch nothing
 *
 * The token is read once and never printed. Delete `.publish-token` (and revoke
 * the token) when you are done.
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const API = 'https://api.github.com'

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback)
}
const has = (name) => process.argv.includes(`--${name}`)

const repoName = arg('repo', 'dsh-taskboard')
const ownerArg = arg('owner', '')
const description = arg('description', 'Sidebar task board for DeepSeek Harness sessions.')
const isPrivate = has('private')
const dryRun = has('dry-run')

await main()

async function main() {
  const token = await readToken()
  if (token === '') {
    if (dryRun) {
      const files = await committedFiles()
      console.log('no token — listing what would be uploaded')
      for (const file of files) console.log(`  ${file}`)
      return
    }
    console.error('No token. Put one in .publish-token (or set GH_TOKEN).')
    process.exitCode = 1
    return
  }

  const files = await committedFiles()
  console.log(`committed files: ${files.length}`)

  const me = await call('/user', token)
  const owner = ownerArg === '' ? me.login : ownerArg
  console.log(`publishing as ${me.login} -> ${owner}/${repoName}`)

  if (dryRun) {
    for (const file of files) console.log(`  ${file}`)
    const head = await run('git', ['rev-parse', 'HEAD'], { cwd: ROOT })
    console.log(`would push commit ${head.stdout.trim()}`)
    return
  }

  await ensureRepo(token, owner, me.login === owner)
  const head = (await run('git', ['rev-parse', 'HEAD'], { cwd: ROOT })).stdout.trim()
  const message = (await run('git', ['log', '-1', '--pretty=%s'], { cwd: ROOT })).stdout.trim()

  // A brand new repository has no commit, and the Git Data API answers
  // 409 "Git Repository is empty" until one exists. The contents API is the
  // only endpoint that can create that first commit, so seed one file and use
  // it as the parent of the real commit.
  const base = await seedIfEmpty(token, owner, files)

  const blobs = []
  for (const file of files) {
    const content = await readFile(join(ROOT, file))
    const blob = await call(`/repos/${owner}/${repoName}/git/blobs`, token, 'POST', {
      content: content.toString('base64'),
      encoding: 'base64',
    })
    blobs.push({ path: file, mode: '100644', type: 'blob', sha: blob.sha })
    console.log(`  blob ${file}`)
  }

  const tree = await call(`/repos/${owner}/${repoName}/git/trees`, token, 'POST', { tree: blobs })
  const commit = await call(`/repos/${owner}/${repoName}/git/commits`, token, 'POST', {
    message,
    tree: tree.sha,
    ...(base === null ? {} : { parents: [base] }),
    author: { name: me.name ?? me.login, email: `${me.id}+${me.login}@users.noreply.github.com` },
  })

  await putRef(token, owner, commit.sha)
  console.log(`\ndone: https://github.com/${owner}/${repoName}`)
  console.log(`commit: ${head} (recreated as ${commit.sha})`)
}

async function readToken() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim()
  try {
    return (await readFile(join(ROOT, '.publish-token'), 'utf8')).trim()
  } catch {
    return ''
  }
}

async function committedFiles() {
  const { stdout } = await run('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 8 * 1024 * 1024 })
  return stdout
    .split('\0')
    .filter((entry) => entry !== '')
    // Writing workflow files needs the `workflow` token scope; a token with only
    // `repo` makes the tree endpoint answer 404 instead of saying why. The file
    // stays in the checkout, so it can be added later from the web UI.
    .filter((entry) => !entry.startsWith('.github/workflows/'))
}

async function ensureRepo(token, owner, isSelf) {
  const path = isSelf ? '/user/repos' : `/orgs/${owner}/repos`
  const response = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify({ name: repoName, description, private: isPrivate, auto_init: false }),
  })
  if (response.ok) {
    console.log('repository created')
    return
  }
  const body = await response.json().catch(() => ({}))
  if (response.status === 422) {
    console.log('repository already exists — updating its ref')
    return
  }
  throw new Error(`create repository failed: ${response.status} ${JSON.stringify(body.errors ?? body)}`)
}

async function seedIfEmpty(token, owner, files) {
  const existing = await fetch(`${API}/repos/${owner}/${repoName}/git/ref/heads/main`, { headers: headers(token) })
  if (existing.ok) {
    const current = await existing.json()
    return current.object.sha
  }

  const seedFile = files.includes('README.md') ? 'README.md' : files[0]
  if (seedFile === undefined) throw new Error('nothing to publish: git ls-files is empty')
  const content = await readFile(join(ROOT, seedFile))
  const seeded = await call(`/repos/${owner}/${repoName}/contents/${seedFile}`, token, 'PUT', {
    message: 'chore: initialise repository',
    content: content.toString('base64'),
  })
  console.log(`seeded ${seedFile} as the initial commit ${seeded.commit.sha.slice(0, 7)}`)
  // A freshly created repository answers 404/409 to the Git Data API until its
  // database finishes initialising, which takes a few seconds.
  await waitForGitData(token, owner)
  return seeded.commit.sha
}

async function waitForGitData(token, owner) {
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const response = await fetch(`${API}/repos/${owner}/${repoName}/commits`, { headers: headers(token) })
    if (response.ok) return
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
}

async function putRef(token, owner, sha) {
  const existing = await fetch(`${API}/repos/${owner}/${repoName}/git/ref/heads/main`, { headers: headers(token) })
  if (existing.ok) {
    const current = await existing.json()
    await call(`/repos/${owner}/${repoName}/git/refs/heads/main`, token, 'PATCH', { sha, force: true })
    console.log(`moved main ${current.object.sha.slice(0, 7)} -> ${sha.slice(0, 7)}`)
    return
  }
  await call(`/repos/${owner}/${repoName}/git/refs`, token, 'POST', { ref: 'refs/heads/main', sha })
  console.log('created main')
}

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dsh-taskboard-publisher',
  }
}

async function call(path, token, method = 'GET', body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: headers(token),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  const parsed = text === '' ? {} : JSON.parse(text)
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status}: ${parsed.message ?? text.slice(0, 200)}`)
  }
  return parsed
}