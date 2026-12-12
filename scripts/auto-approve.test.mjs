import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { parse } from 'yaml'

const workflow = parse(readFileSync(new URL('../.github/workflows/auto-approve.yml', import.meta.url), 'utf8'))
const job = workflow.jobs['auto-approve']

test('only main can run the credentialed sweep', () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), ['schedule', 'workflow_dispatch'])
  assert.equal(job.if, "github.ref == 'refs/heads/main'")
  assert.equal(job.environment, 'auto-approve')
})

test('sweep reconciles App reviews against repository, checks and Devin threads', async () => {
  const pr = {
    number: 1, state: 'open', draft: false, title: 'ci: [low] example',
    head: { sha: 'head', repo: { id: 1 } }, base: { repo: { id: 1 } },
    user: { type: 'User', login: 'maintainer' },
  }
  const oldFailure = { id: 1, name: 'lint', app: { id: 1 }, status: 'completed', conclusion: 'failure' }
  const retry = { ...oldFailure, id: 2, conclusion: 'success' }
  const running = { ...retry, status: 'in_progress', conclusion: null }
  for (const [headRepo, conclusions, openThread, approved, expected] of [
    [1, ['success', 'neutral', 'skipped'], false, false, ['approve']],
    [1, ['success'], false, true, []],
    [1, ['success', 'failure'], false, true, ['dismiss']],
    [1, [], false, false, []],
    [1, [], false, true, []],
    [1, [running], false, true, []],
    [1, [running], true, true, ['dismiss']],
    [1, [retry, oldFailure], false, false, ['approve']],
    [1, [retry, { ...oldFailure, app: { id: 2 } }], false, true, ['dismiss']],
    [1, ['success'], true, true, ['dismiss']],
    [2, ['success'], false, false, []],
    [2, ['success'], false, true, ['dismiss']],
  ]) {
    pr.head.repo.id = headRepo
    const actions = []
    const app = 'review-app[bot]'
    const pulls = {
      list() {}, listReviews() {}, get: () => ({ data: pr }),
      createReview() { actions.push('approve'); return { data: { id: 9 } } },
      dismissReview({ review_id }) { assert.equal(review_id, 9); actions.push('dismiss') },
    }
    const reviews = [{ id: 3, user: { login: 'human' }, state: 'APPROVED' }]
    if (approved) reviews.push({ id: 9, user: { login: app }, state: 'APPROVED' })
    const github = {
      rest: { pulls, repos: { getCollaboratorPermissionLevel: () => ({ data: { permission: 'write' } }) } },
      paginate: (method) => method === pulls.list ? [pr] : reviews,
      graphql: () => ({ repository: { pullRequest: { reviewThreads: {
        pageInfo: { hasNextPage: false },
        nodes: [{ isResolved: !openThread, comments: { nodes: [{ author: { login: 'devin-ai-integration' } }] } }],
      } } } }),
    }
    const checks = {
      rest: { checks: { listForRef() {} } },
      paginate: () => conclusions.map((run, id) => typeof run === 'string'
        ? { id, name: String(id), app: { id: 1 }, status: 'completed', conclusion: run }
        : run),
    }
    await runInNewContext(`(async () => { ${job.steps.at(-1).with.script} })()`, {
      github, getOctokit: () => checks, process: { env: { APP_LOGIN: app } },
      context: { repo: { owner: 'test', repo: 'docs' } },
      core: { info() {}, error: assert.fail, setFailed: assert.fail },
    })
    assert.deepEqual(actions, expected)
  }
})
