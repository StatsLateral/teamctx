# Plain-language message when a GitHub sign-in can't read a project

Issue: #342. Branch: `feat/github-signin-access-message`.

## Why

A member invited **by email** who signs in with a **GitHub account that is not a
collaborator** on the private repo sees a developer's error on the hosted site:

> StatsLateral/<repo> could not be read: github: repo StatsLateral/<repo> not
> found (or PAT lacks access)

The behaviour is correct — GitHub returns a 404 (not a 403) so it never confirms
to a stranger that the repo exists — but the wording is wrong for this reader.
"PAT" means nothing to a non-technical member, and the message hides the one
thing they can do: sign in with Google using their invited address, or ask the
manager to add their GitHub account.

## What changes

Error mapping in our own view layer, no new plumbing:

1. The adapter marks its repo-404 (`err.code = 'GITHUB_REPO_404'`, in
   `src/adapters/github.js`). The message text is unchanged, so the CLI and the
   logs still get the precise technical reason.
2. `openProject` (`src/oauth/project-view.js`) intercepts every such 404 above
   the generic fallback, so no web page ever echoes "PAT" or a raw status.

Two messages cover the two sign-in paths:

- **GitHub sign-in** (reads with its own token): the 404 is about that account.
  We never confirm the repo exists, so the copy stays conditional:
  > {owner}/{repo} could not be read with your GitHub account. If you were
  > invited by email, sign in with Google instead. Otherwise, check the address.
- **Google sign-in** (reads through the credential the project lent): a 404
  means that credential can no longer see the repo. The manager fixes it:
  > {owner}/{repo} could not be read through the GitHub access its manager lent.
  > Ask the manager to re-check the project's GitHub access in Settings.

A non-404 failure (500, parse error, network drop) still falls through to the
generic `could not be read: ${e.message}` line, unchanged; none of those carry
"PAT".

## Decision: the message never confirms the repo exists

An earlier draft said the confident "shared with your email, not this GitHub
account" wording whenever `projectRepoToken(owner, repo)` returned a lent token
(a lent token proves the project is real and private). Review (#345) rejected
this: showing it to **any** GitHub sign-in who reaches the URL confirms, to
anyone who guesses `owner/repo`, that a private repo exists and is a teamctx
project shared by email — exactly what GitHub's 404 exists to prevent. So the
GitHub-sign-in copy is **always conditional**, lent token or not. `prefetch`
already 404s before any message is built, so access control is unchanged; the
repo stays private.

## Scope

**In:** the adapter error marker; the 404 branch in `openProject`; the two
message strings.

**Out / unchanged:** the adapter's message text (kept for the CLI and logs); any
access-control behaviour; the existing 401 branch and `member-access.js`'s own
messages.

## Tests

`api/project-view.test.js` drives this path with `repo.prefetchError` /
`prefetchErrorCode` and a stubbed `GithubSession`:

- A GitHub sign-in whose prefetch 404s **with** a lent token still gets the
  conditional copy and never claims "shared with your email" — the leak guard.
- Same 404 with **no** lent token → the same conditional copy.
- A Google sign-in hitting the same 404 gets its lent-credential message.
- A small adapter unit test asserts the real 404 carries the marker while
  keeping its technical message.

The existing 401 tests and the generic "could not be read" test stay green.

A live check on the fork deployment confirmed the new page: a GitHub account
that is not a collaborator on a by-email-shared project, with no "PAT" shown.
