# Required review policy

PRs need independent human approval according to their risk tier, whatever
their base branch.
GitHub's native required approvals enforce it, and one small workflow,
`.github/workflows/auto-approve.yml`, supplies the approval for PRs that need
no human. The policy supplements CI and conversation resolution; it does not
replace them. It follows the policy in celestia-node.
Approvals are not bound to a commit: they persist across later pushes.

## Review requirements

| Title tag | Independent human approvals |
| --- | --- |
| Low | 0 when eligible for App approval, otherwise 1 |
| Medium | 0 when eligible for App approval, otherwise 1 |
| High | 1 |

A trusted author is a human with write, maintain, or admin permission, or
Dependabot. This repository has no `.github/dependabot.yml`, so Dependabot's
title tag is not fixed by a protected config. Other bot-authored PRs (including
coding agents) and PRs from people without write permission always need one
human approval. The maintainer who prompted an agent may give it.

The tier comes only from the PR title's conventional-commit `[low]`,
`[medium]`, or `[high]` tag. This repository does not lint PR titles in CI.
Reviewers confirm the chosen tag, as described in the README's Contribution
guidelines.

## How it is enforced

`main` branch protection or a ruleset requires one approving review and
code-owner review. GitHub itself then guarantees the rest: the author cannot
approve their own PR, drafts cannot merge, a change request from a reviewer
with write access blocks the merge, and approvals survive pushes because stale
approvals are not dismissed.

The App requests a sweep every 30 minutes. GitHub can delay scheduled runs
by hours. To request a sweep directly, run
`gh workflow run auto-approve.yml --ref main`. Each sweep evaluates open PRs:

- The PR is ready for review, comes from a branch in this repository, has a
  trusted author and carries a `[low]` or `[medium]` title tag.
- The head commit has at least one check run. All latest check runs have
  completed with a successful, skipped or neutral conclusion.
- Every review thread opened by Devin is resolved.

The sweep grants a missing App approval when all requirements pass and dismisses
existing App approvals when a requirement fails. Missing or unfinished checks
defer the decision while the other requirements hold. GitHub enforces required
checks and conversation resolution between sweeps. Fork PRs require a human review. The workflow reads the GitHub API
and runs from `main` without checking out PR code.

`CODEOWNERS` assigns `@jcstein` to this policy, `auto-approve.yml`,
`CODEOWNERS` itself, `AGENTS.md`, and `CLAUDE.md`. Because the author picks the
tier, code-owner review ensures a `[low]` PR cannot change this policy or those
agent instruction files without @jcstein's approval; the App's approval never
satisfies code-owner review. Other files under `.github/`, including CI
workflows, have no code owner, so the App's approval covers them like any other
change.

## Administrator setup

docs reuses the GitHub App that auto-approves celestia-node and celestia-app
PRs.

1. Add this repository to the App's installation. The App needs the
   **Pull requests: write** and **Contents: write** repository permissions
   (metadata read is implicit). GitHub counts an App's approval only when the
   App has write access to the repository; with Pull requests alone its
   approvals exist but do not satisfy the required review. The workflow still mints a
   token limited to pull requests.
2. Create an `auto-approve` environment whose deployment branches are limited
   to `main`. Store the App's client ID as the `AUTO_APPROVE_CLIENT_ID`
   variable and its private key as the `AUTO_APPROVE_PRIVATE_KEY` secret in
   that environment, not at repository level.
3. Confirm on a test PR that the App's approval counts toward the required
   approval, and that retitling to `[high]` dismisses it.
4. On `main`, require 1 approving review, code-owner review, and conversation
   resolution. Require the GitHub Actions checks `eslint`, `link-check` and
   `deploy`. Leave "Dismiss stale pull
   request approvals when new commits are pushed" and "Require approval of the
   most recent reviewable push" disabled.
5. Keep "Allow GitHub Actions to create and approve pull requests" disabled.
   The App, not `GITHUB_TOKEN`, supplies approvals.

Stacked PRs from branches in this repository follow the same requirements.
