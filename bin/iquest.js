#!/usr/bin/env node
import { Command, InvalidArgumentError } from 'commander'
import { readFile } from 'node:fs/promises'
import { ApiError, createApi } from '../src/api.js'
import { forgetCookie, importCookie, loadCookie, loginWithEdge, whoAmI } from '../src/auth.js'
import { languageId, template } from '../src/templates.js'

const packageInfo = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const program = new Command()
  .name('iquest')
  .description('Operate the IQuest GPU-kernel competition.')
  .version(packageInfo.version)
  .option('--json', 'write compact JSON')
  .exitOverride()

function print(data) {
  const text = JSON.stringify(data ?? null, null, program.opts().json ? undefined : 2)
  process.stdout.write(text + '\n')
}

function diagnostic(data) {
  process.stderr.write(JSON.stringify(data) + '\n')
}

async function api() {
  return createApi(await loadCookie())
}

async function readText(path) {
  if (path !== '-') return readFile(path, 'utf8')
  let text = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) text += chunk
  return text
}

function integer(value, min, max) {
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new InvalidArgumentError('expected an integer between ' + min + ' and ' + max)
  }
  return number
}

function timeout(value) {
  return integer(value, 1, 86_400)
}

function query(parent, name, description, procedure, input = () => undefined) {
  return parent.command(name).description(description).action(async (...args) => {
    const client = await api()
    print(await client.rpc(procedure, input(...args.slice(0, -2))))
  })
}

const auth = program.command('auth').description('Manage the local IQuest session.')
auth.command('status').description('Show the signed-in IQuest account.')
  .action(async () => print(await whoAmI(await api())))
auth.command('login').description('Sign in with GitHub in a temporary Edge window.')
  .option('--timeout <seconds>', 'time to complete sign-in', timeout, 300)
  .option('--edge-executable <path>', 'path to the Microsoft Edge executable')
  .action(async options => {
    diagnostic({ type: 'login', message: 'Complete GitHub sign-in in the Edge window.' })
    print(await loginWithEdge(options.timeout * 1000, options.edgeExecutable))
  })
auth.command('import').description('Validate and save an IQuest Cookie header from stdin.')
  .action(async () => {
    if (process.stdin.isTTY) throw new ApiError('Pipe a Cookie header to stdin.', { code: 'USAGE' })
    print(await importCookie(await readText('-')))
  })
auth.command('logout').description('Remove the saved local session.')
  .action(async () => print(await forgetCookie()))

program.command('health').description('Read the platform readiness endpoint.')
  .action(async () => print(await (await api()).json('/api/readyz')))

const contests = program.command('contests').description('List contests and view standings or quota.')
query(contests, 'list', 'List visible contests.', 'contests.list')
query(contests, 'show <contest>', 'Show contest tasks, registration, and quota.', 'contests.get', id => ({ id }))
query(contests, 'standings <contest>', 'Read contest standings.', 'contests.standings', id => ({ id }))
query(program, 'user <username>', 'Show a public competitor profile.', 'users.getByUsername', username => ({ username }))

const problems = program.command('problems').description('Inspect problems and create starter files.')
const task = (contestId, slug) => ({ contestId, slug })
query(problems, 'show <contest> <problem>', 'Show statement, parameters, GPUs, and scoring.', 'problems.getById', task)
query(problems, 'leaderboard <contest> <problem>', 'Read a problem leaderboard.', 'submissions.getProblemLeaderboard', task)
problems.command('list <contest>').description('List the tasks in a contest.').action(async id => {
  const contest = await (await api()).rpc('contests.get', { id })
  print(contest.tasks)
})
problems.command('template <contest> <problem>').description('Write a starter kernel to stdout.')
  .option('-l, --language <language>', 'cuda, triton, or cute', languageId, 'cuda')
  .action(async (contestId, slug, { language }) => {
    const problem = await (await api()).rpc('problems.getById', task(contestId, slug))
    process.stdout.write(template(problem.parameters, language))
  })

const submissions = program.command('submissions').description('Inspect and invalidate your submissions.')
query(submissions, 'show <id>', 'Show source, test results, and benchmarks.', 'submissions.getSubmissionById', id => ({ id }))
submissions.command('list').description('List your submissions.')
  .option('--contest <contest>', 'filter by contest')
  .option('--problem <slug>', 'filter by problem, requires --contest')
  .action(async ({ contest, problem }) => {
    const client = await api()
    if (problem && !contest) throw new ApiError('--problem requires --contest.', { code: 'USAGE' })
    if (problem) {
      print(await client.rpc('problems.getSubmissions', { contestId: contest, problemSlug: problem }))
      return
    }
    const all = await client.rpc('submissions.getAllUserSubmissions')
    print(contest ? all.filter(item => item.contestConfigurationId === contest ||
      item.problem?.contestId === contest) : all)
  })
submissions.command('source <id>').description('Write the visible submission source to stdout.')
  .action(async id => {
    const { code } = await (await api()).rpc('submissions.getSubmissionById', { id })
    if (typeof code !== 'string') throw new ApiError('Submission source is unavailable.', { code: 'SOURCE_UNAVAILABLE' })
    process.stdout.write(code)
  })
submissions.command('invalidate <id>').description('Exclude your submission from competitive views.')
  .action(async submissionId => {
    const client = await api()
    print(await client.rpc('submissions.invalidateOwnSubmission', { submissionId }, { mutation: true }))
  })

program.configureOutput({
  writeErr: () => {},
  outputError: () => {},
})

try {
  await program.parseAsync()
} catch (error) {
  if (error.exitCode === 0) process.exitCode = 0
  else {
    const code = error.code?.startsWith('commander.') ? 'USAGE' : error.code ?? 'ERROR'
    diagnostic({
      error: { code, message: error.message, status: error.status, ...error.details },
    })
    process.exitCode = error.status === 401 || code === 'UNAUTHORIZED' ? 3 :
      code === 'WAIT_TIMEOUT' ? 12 : code === 'USAGE' ? 2 : 1
  }
}
