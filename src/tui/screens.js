import { whoAmI } from '../auth.js'
import { template } from '../templates.js'

const score = units => typeof units === 'number' ? (units / 10_000).toFixed(2) + ' pts' : '—'
const time = ms => typeof ms === 'number' ? ms.toFixed(4) + ' ms' : '—'
const beijingTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
})
const date = value => value && Number.isFinite(new Date(value).valueOf())
  ? beijingTime.format(new Date(value)) + ' UTC+8' : '—'
const option = (label, route, detail) => ({ label, route, detail })

export function evaluationLines(data = {}) {
  const passed = data.passed_tests ?? data.passedTests
  const total = data.total_tests ?? data.totalTests
  const runtime = data.total_runtime_ms ?? data.totalRuntimeMs
  const points = data.contest_score_units ?? data.contestScoreUnits
  const benchmarks = data.benchmark_results ?? data.benchmarkResults ?? []
  const lines = [
    data.status,
    total != null ? 'Tests passed: ' + (passed ?? '—') + ' / ' + total : null,
    runtime != null ? 'GPU runtime: ' + time(runtime) : null,
    points != null ? 'Score: ' + score(points) : null,
    data.evaluation_ms != null ? 'Evaluation: ' + time(data.evaluation_ms) : null,
    data.message ?? data.errorMessage,
    data.details ?? data.errorDetails,
    data.stderr,
    data.stdout,
  ].filter(value => typeof value === 'string' && value.trim())
  if (benchmarks.length) {
    lines.push('', 'Benchmarks')
    for (const item of benchmarks) {
      lines.push((item.name ?? 'Case ' + item.test_id) + '   ' + time(item.runtime_ms))
    }
  }
  return lines
}

export async function loadScreen(api, route, signal) {
  const rpc = (procedure, input) => api.rpc(procedure, input, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  })
  const { contestId, slug, problem } = route
  const task = { contestId, slug }
  switch (route.kind) {
    case 'home': {
      const account = await whoAmI({
        json: path => api.json(path, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) }),
      }).catch(error => {
        if (error.code === 'UNAUTHORIZED') return null
        throw error
      })
      return {
        title: 'Home',
        lines: [account ? 'Signed in as ' + (account.username ?? account.name ?? account.id) :
          'Sign in with iquest auth login to see invited contests and run evaluations.'],
        items: [
          option('Contests', { kind: 'contests' }),
          option('My submissions', { kind: 'submissions' }),
          option('Resume an evaluation', { kind: 'resume' }),
        ],
      }
    }
    case 'contests': {
      const contests = await rpc('contests.list')
      const sorted = [...contests].sort((left, right) =>
        Number(right.state === 'RUNNING') - Number(left.state === 'RUNNING'))
      return {
        title: 'Contests',
        lines: contests.length ? [] : ['No visible contests. Use iquest auth status to check your session.'],
        items: sorted.map(contest => option(contest.title, { kind: 'contest', contestId: contest.id },
          [contest.state, contest.taskCount != null ? contest.taskCount + ' problems' : null,
            contest.state === 'UPCOMING' ? 'opens ' + date(contest.opensAt) : 'closes ' + date(contest.closesAt)]
            .filter(Boolean).join(' · '))),
      }
    }
    case 'contest': {
      const contest = await rpc('contests.get', { id: contestId })
      return {
        title: contest.title,
        lines: [contest.state + ' · ' + date(contest.opensAt) + ' — ' + date(contest.closesAt),
          'Submits: ' + (contest.submitsUsed ?? '—') + ' / ' + (contest.submitLimit ?? '—')],
        items: [
          ...(contest.tasks ?? []).map(task => option(task.label + '  ' + task.title,
            { kind: 'problem', contestId, slug: task.slug }, task.slug)),
          option('Contest standings', { kind: 'standings', contestId }),
        ],
      }
    }
    case 'problem': {
      const problem = await rpc('problems.getById', task)
      const settings = { contestId, slug, problem }
      return {
        title: problem.title,
        lines: [contestId + ' / ' + slug + ' · ' + (problem.gpus?.join(', ') || 'GPU unspecified')],
        items: [
          option('Read problem', { kind: 'statement', ...settings }),
          option('Run sample tests', { kind: 'source', mode: 'run', ...settings }),
          option('Submit for evaluation', { kind: 'source', mode: 'submit', ...settings }),
          option('Problem leaderboard', { kind: 'leaderboard', ...settings }),
          option('My submissions for this problem', { kind: 'submissions', ...settings }),
          option('View starter kernels', { kind: 'templates', ...settings }),
        ],
      }
    }
    case 'statement':
      return {
        title: problem.title + ' · Statement',
        document: problem.description ?? 'No problem statement.',
        lines: problem.parameters?.map(param =>
          param.name + '  ' + param.type + (String(param.pointer) === 'true' ? '*' : '')) ?? [],
      }
    case 'templates':
      return {
        title: problem.title + ' · Starter kernels',
        items: [['CUDA C++', 'cuda'], ['Triton', 'python'], ['CuTe DSL', 'cute']].map(([label, language]) =>
          option(label, { kind: 'document', title: problem.title + ' · ' + label,
            document: template(problem.parameters, language) })),
      }
    case 'standings': {
      const data = await rpc('contests.standings', { id: contestId })
      return {
        title: data.contest.title + ' · Standings',
        document: data.rows.map(row => '#' + row.rank + '   ' + row.username + '   ' +
          score(row.totalScoreUnits)).join('\n') || 'No ranked entries.',
      }
    }
    case 'leaderboard': {
      const rows = await rpc('submissions.getProblemLeaderboard', task)
      return {
        title: problem.title + ' · Leaderboard',
        document: rows.map((row, index) => '#' + (row.rank ?? index + 1) + '   ' +
          row.username + '   ' + score(row.contestScoreUnits) + '   ' +
          time(row.totalRuntimeMs)).join('\n') || 'No ranked entries.',
      }
    }
    case 'submissions': {
      const items = slug
        ? (await rpc('problems.getSubmissions', { contestId, problemSlug: slug })).submissions
        : await rpc('submissions.getAllUserSubmissions')
      return {
        title: problem ? problem.title + ' · My submissions' : 'My submissions',
        lines: items.length ? [] : ['No submissions.'],
        items: items.map(item => option([item.status, item.moderationStatus, item.problem?.title ?? problem?.title]
          .filter(Boolean).join(' · '), { kind: 'submission', id: item.id },
        [item.language, item.gpuType, date(item.createdAt)].filter(Boolean).join(' · '))),
      }
    }
    case 'submission': {
      const submission = await rpc('submissions.getSubmissionById', { id: route.id })
      return {
        title: submission.problem?.title ?? 'Submission',
        lines: [
          'Submission ID: ' + route.id,
          [submission.language, submission.gpuType, submission.moderationStatus].filter(Boolean).join(' · '),
          submission.status,
        ],
        items: [
          option('View results', { kind: 'document', title: 'Submission results',
            document: evaluationLines(submission).join('\n') }),
          ...(typeof submission.code === 'string' ? [
            option('View source', { kind: 'document', title: 'Submission source', document: submission.code }),
          ] : []),
        ],
      }
    }
    case 'document':
      return route
    default:
      throw new Error('Unknown screen: ' + route.kind)
  }
}
