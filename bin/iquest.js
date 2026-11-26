#!/usr/bin/env node
import { Command, InvalidArgumentError, Option } from 'commander'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { ApiError, createApi } from '../src/api.js'
import { forgetCookie, importCookie, loadCookie, loginWithEdge, signOut, whoAmI } from '../src/auth.js'
import { zshCompletion } from '../src/completion.js'
import { enqueue, lookupEvaluation, waitForEvaluation } from '../src/evaluations.js'
import { languageChoices, languageId, template } from '../src/templates.js'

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

const languageOption = () => new Option('-l, --language <language>', 'kernel language')
  .choices(languageChoices).argParser(languageId)

async function jsonFile(path) {
  try {
    const contents = JSON.parse(await readText(path))
    if (typeof contents !== 'object' || !contents || Array.isArray(contents)) throw new Error()
    return contents
  } catch (cause) {
    throw new ApiError('Expected a readable JSON object in ' + path + '.', { code: 'USAGE', cause })
  }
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
  .option('--remote', 'also sign out on IQuest using the current session')
  .action(async ({ remote }) => {
    if (remote) await signOut(await loadCookie())
    print(await forgetCookie())
  })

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
  .addOption(languageOption().default('cuda'))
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
      const { submissions: items } = await client.rpc('problems.getSubmissions', {
        contestId: contest, problemSlug: problem,
      })
      if (!Array.isArray(items)) {
        throw new ApiError('IQuest returned an invalid problem submission list.', { code: 'PROTOCOL' })
      }
      print(items)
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

function waitOptions(command) {
  return command
    .option('--timeout <seconds>', 'maximum wait for the evaluation', timeout, 900)
    .option('--events', 'write progress events as JSON lines to stderr')
}

async function printEvaluation(client, receipt, options) {
  const result = await waitForEvaluation(client, receipt, {
    timeoutMs: options.timeout * 1000,
    after: options.after,
    onEvent: options.events ? event => diagnostic({ type: 'evaluation.event', ...event }) : undefined,
  })
  print(result)
  if (!['PASSED', 'ACCEPTED'].includes(result.status)) process.exitCode = 10
}

function submitCommand(mode, description) {
  waitOptions(program.command(mode + ' <contest> <problem> <file>')
    .description(description)
    .addOption(languageOption())
    .option('--gpu <name>', 'GPU type', 'H20')
    .option('--request-id <uuid>', 'reuse a request ID for an identical evaluation')
    .option('--wait', 'wait for the final verdict'))
    .action(async (contestId, problemSlug, path, options) => {
      const inferred = { '.cu': 'cuda', '.cpp': 'cuda', '.py': 'python' }[extname(path).toLowerCase()]
      const language = options.language ?? inferred
      if (!language) throw new ApiError('Supply --language for this file or stdin.', { code: 'USAGE' })
      if (path === '-' && process.stdin.isTTY) {
        throw new ApiError('Pipe the source to stdin when using -.', { code: 'USAGE' })
      }
      const code = await readText(path)
      if (!code.trim() || code.length > 524_288) {
        throw new ApiError('Kernel source must contain 1 to 524,288 characters.', { code: 'USAGE' })
      }
      const client = await api()
      const receipt = await enqueue(client, mode, {
        contestId, problemSlug, code, language, gpuType: options.gpu.toUpperCase(),
      }, {
        requestId: options.requestId,
        onRequest: requestId => diagnostic({ type: 'evaluation.request', requestId }),
      })
      if (!options.wait) print(receipt)
      else {
        diagnostic({ type: 'evaluation.receipt', requestId: receipt.requestId,
          jobId: receipt.jobId, submissionId: receipt.submissionId })
        await printEvaluation(client, receipt, options)
      }
    })
}

submitCommand('run', 'Run a kernel against the sample tests.')
submitCommand('submit', 'Submit a kernel for full tests and benchmarking.')

const evaluations = program.command('evaluations').description('Look up or resume evaluation jobs.')
function evaluationLookupOptions(command) {
  return command.option('--request-id', 'interpret the ID as a client request ID')
}
const ids = (id, byRequest) => byRequest ? { requestId: id } : { jobId: id }
evaluationLookupOptions(evaluations.command('show <id>').description('Return the latest job receipt.'))
  .action(async (id, { requestId }) => print(await lookupEvaluation(await api(), ids(id, requestId))))
waitOptions(evaluationLookupOptions(evaluations.command('wait <id>').description('Replay events and wait for a terminal verdict.')))
  .option('--after <event-id>', 'resume after a previously processed event', value => integer(value, 0, Number.MAX_SAFE_INTEGER), 0)
  .action(async (id, options) => {
    const client = await api()
    await printEvaluation(client, await lookupEvaluation(client, ids(id, options.requestId)), options)
  })

const organizer = program.command('organizer').description('Operations for accounts with the organizer role.')
query(organizer, 'status', 'Show worker, GPU, and queue state.', 'organizer.status')
query(organizer, 'usage <contest>', 'Show contest GPU use.', 'organizer.gpuUsage', contestId => ({ contestId }))
query(organizer, 'configurations', 'List contest configurations and problem catalog.', 'contests.configurations')
query(organizer, 'invitations <contest>', 'List contest invitations.', 'contests.invitations', id => ({ id }))
query(organizer, 'review <submission-id>', 'Show private submission review.', 'organizer.inspect', submissionId => ({ submissionId }))

function mutation(procedure, input) {
  return api().then(client => client.rpc(procedure, input, { mutation: true })).then(print)
}
organizer.command('invite <contest> <github-user...>').description('Invite GitHub accounts.')
  .action(async (id, users) => {
    const names = [...new Set(users.flatMap(user => user.toLowerCase().split(/[\s,]+/)).filter(Boolean))]
    if (!names.length || names.length > 2000) {
      throw new ApiError('Supply between 1 and 2000 distinct GitHub usernames.', { code: 'USAGE' })
    }
    const client = await api()
    const results = []
    for (let offset = 0; offset < names.length; offset += 200) {
      const batch = names.slice(offset, offset + 200)
      try {
        results.push(...await client.rpc('contests.invite', { id, names: batch.join('\n') }, { mutation: true }))
      } catch (error) {
        throw new ApiError(error.message, { code: error.code, status: error.status, completed: results, cause: error })
      }
    }
    print(results)
  })
organizer.command('uninvite <contest> <github-id>').description('Remove a contest invitation.')
  .action(async (id, githubId) => mutation('contests.uninvite', { id, githubId }))
organizer.command('save <json-file>').description('Save contest configuration.')
  .option('--create', 'create a new contest')
  .option('--confirm-start', 'confirm an imminent start and configuration lock')
  .action(async (path, options) => mutation('contests.save', {
    ...await jsonFile(path), create: Boolean(options.create),
    ...(options.confirmStart ? { confirmStart: true } : {}),
  }))
organizer.command('delete <contest>').description('Delete a contest and its evaluations.')
  .requiredOption('--confirm <contest>', 'repeat the contest ID')
  .action(async (id, { confirm }) => {
    if (confirm !== id) throw new ApiError('--confirm must match the contest ID.', { code: 'USAGE' })
    await mutation('contests.delete', { id })
  })
organizer.command('decide <json-file>').description('Record a private review verdict.')
  .action(async path => mutation('organizer.decide', await jsonFile(path)))

program.command('completion').description('Generate a shell completion script.')
  .command('zsh').description('Write the zsh completion script to stdout.')
  .action(() => process.stdout.write(zshCompletion(program)))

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
