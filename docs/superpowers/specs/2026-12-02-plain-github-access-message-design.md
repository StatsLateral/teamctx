# Plain-language message when a GitHub sign-in can't read a project

Issue: #342. Branch: `feat/github-signin-access-message`.

## Why

A member invited **by email** who signs in with a **GitHub account that is not a
collaborator** on the private repo sees, on the hosted site:

> Something went wrong — StatsLateral/&lt;repo&gt; could not be read: github: repo
> StatsLateral/&lt;repo&gt; not found (or PAT lacks access)

The behaviour is correct — the private repo stays private, and GitHub returns a
404 (not a 403) precisely so it never confirms a stranger that the repo exists.
Only the message is wrong for this reader: it is a developer's sentence, and
"PAT" means nothing to a non-technical member. The person *can* act on this — by
signing in with Google using their invited address, or by asking the manager to
add their GitHub account — but the current message tells them none of that.

## How it reaches the page today

1. `accessFor` (`src/oauth/project-view.js:66`) — a GitHub sign-in carries
   `user.token`, so the project is read with **their own token** and `actor.source
   = 'github'`. (A Google sign-in has no token and reads through the credential the
   project lends, via `src/oauth/member-access.js`.)
2. `openProject` builds a `GithubSession` and calls `prefetch()`.
3. `prefetch()` → `#getDefaultBranch()` → GitHub 404 → the adapter throws
   `github: repo <owner>/<repo> not found (or PAT lacks access)`
   (`src/adapters/github.js:256`).
4. The catch in `openProject` (`project-view.js:118`) already remaps a **401**
   into friendly copy, keyed on `checkRoster` / sign-in kind. A **404** matches no
   branch, so it falls through to the generic
   `throw new ProjectViewError(\`${owner}/${repo} could not be read: ${e.message}\`)`
   (line 129), and `errorPage` (`src/views/error.js`) prints it verbatim under
   "Something went wrong".

So the one string a web reader can ever see with "PAT" in it is the adapter's
404 message, surfaced through that generic fallback. Everything else that says
"PAT" in the tree is `PATCH`/`PATH`, never shown.

## What changes

A new branch in the `openProject` catch, **above** the generic line 129, that
intercepts **every** GitHub **404** (`e.code === 'GITHUB_REPO_404'`) so the raw
adapter sentence — the only web-reachable text with "PAT" in it — never reaches a
page, whichever way the person signed in. The adapter message itself is left
exactly as is, so the CLI and the server logs still get the precise technical
reason. This is error mapping in our own view layer, as the issue asks; no new
plumbing.

Inside that branch:

- **A GitHub sign-in** (`actor.source === 'github'`) reads with its *own* token,
  so a 404 is about that account — the invited-by-email case. It gets the plain
  copy below (confident when a credential is lent, conditional otherwise).
- **A Google sign-in** reads through the credential the project lent; a 404 there
  means that credential can no longer see the repo. It gets a short
  manager-directed message (check the project's GitHub access) — still no "PAT",
  no raw status.

A non-404 failure (a 500, a parse error, a network drop) still falls through to
the generic `could not be read: ${e.message}` line, unchanged; none of those carry
"PAT".

Nothing about access control changes. The repo stays private; we only change the
words shown after the same refusal.

### The three decisions, and what I recommend

**1. How the catch recognises a 404.** The adapter throws a *plain* `Error` whose
only signal is its message. The existing 401 branch sniffs the message
(`/→ 401\b/`). I recommend instead giving the adapter's 404 a small, explicit
marker and keying on that, rather than string-matching user-facing prose that is
likely to be reworded:

- In `github.js:256`, attach a code/status to the thrown error — keep the same
  message text (CLI/logs unchanged), e.g.
  `const err = new Error('github: repo … not found (or PAT lacks access)'); err.status = 404; err.code = 'GITHUB_REPO_404'; throw err;`
- In `project-view.js`, branch on `e.code === 'GITHUB_REPO_404'`.

  *Alternative (lighter, more fragile):* match the message string in the catch and
  touch no other file. Mirrors the 401 precedent but couples the web layer to the
  adapter's wording. I prefer the coded error; it is a two-line adapter change and
  the test mock update below.

**2. How much the message asserts.** The issue's suggested wording states "this
project was shared with your email address" — but at this point we have *not*
verified that; a 404 also covers a genuinely wrong URL or a repo that does not
exist. The codebase is careful not to assert what it cannot prove (see
`member-access.js`, which names the exact address it checked). Two honest ways:

- **(a) Conditional wording, no extra lookup.** Say it as a likely cause, not a
  fact: *"You're signed in with GitHub, but this project may have been shared with
  your email address instead. If you were invited by email, sign in with Google
  using that address — or ask the project manager to add your GitHub account to
  the repo."*
- **(b) Confirm first with an existing helper (recommended).**
  `projectRepoToken(owner, repo)` is **already imported** here and is keyed by the
  exact `owner/repo`. If it returns a token, the manager has lent access to *this*
  project, so the project is real and private and the invited-by-email case is
  almost certainly what happened — then the assertive, most helpful wording is
  safe. If there is no lent token, fall back to (a)'s conditional phrasing. This
  stays "mapping in our own views" (no new module, no new fetch beyond a KV read we
  already do elsewhere) while letting us be both precise and honest.

  I recommend **(b)**: it gives the clearest message exactly when we can stand
  behind it, and never claims a sharing that we cannot confirm.

**3. Terminal message vs. re-sign-in.** The 401 branch sends a GitHub sign-in back
through sign-in (a fresh token may fix it). A 404 is **not** fixed by re-signing
in with the *same* GitHub account, so this stays a terminal, informational error
page (HTTP **403**, as the current "could not be read" path already returns), not
a redirect. The person's next step is a different identity (Google) or a roster
change by the manager.

### Proposed copy (with decision 2b)

One short line each — the fault, then the one thing to do:

- **GitHub sign-in, lent token present (project is real and private):**
  > **{owner}/{repo}** was shared with your email, not this GitHub account. Sign
  > in with Google using your invited address, or ask the manager to add your
  > GitHub account.
- **GitHub sign-in, no lent token (can't confirm it's a shared project):**
  > **{owner}/{repo}** could not be read with your GitHub account. If you were
  > invited by email, sign in with Google instead. Otherwise, check the address.
- **Google sign-in, lent credential 404s:**
  > **{owner}/{repo}** could not be read through the GitHub access its manager
  > lent. Ask the manager to re-check the project's GitHub access in Settings.

None mentions "PAT" or a status code.

## Scope

**In:** the new 404 branch in `openProject`; the adapter error marker (decision 1);
the two message strings; and, for 2b, the `projectRepoToken` check already
available in the module.

**Out / unchanged:**

- `src/adapters/github.js` message **text** — kept verbatim for the CLI and logs
  (only a non-visible `code`/`status` is added).
- Any access-control behaviour — the repo stays private; a 404 is still a 404.
- The **401** branch and `member-access.js`'s own roster/consent messages. (A
  Google sign-in's *404* is newly mapped here too — see "What changes" — purely so
  no 404 echoes "PAT"; its access checks are untouched.)
- Other hosted pages: the same `openProject` is the single choke point every
  project page reads through, so one branch covers them all.

## Tests

`api/project-view.test.js` already drives this exact path with
`repo.prefetchError` and a stubbed `GithubSession` (lines 12–41, 272–284). Plan:

- **New:** a GitHub sign-in (`MANAGER`-shaped user with a `token`) whose prefetch
  404s **and** a lent token is present → body shows the "shared with your email
  address" copy, no "PAT", no "could not be read: github:"; status 403.
- **New:** same 404 with **no** lent token → body shows the conditional copy, no
  "PAT".
- **New (guard):** a **Google** sign-in hitting the same 404 still gets its
  existing lent-credential message, not the GitHub-account copy — the branch is
  gated on `actor.source === 'github'`.
- **Update:** the stub's `prefetch()` currently throws a bare `Error`; it will set
  `err.code = 'GITHUB_REPO_404'` (or the chosen marker) so the test exercises the
  coded path, and a small adapter unit test asserts the real 404 carries the
  marker while keeping its message.
- **Unchanged:** the existing 401 tests (286+) and the generic "could not be read"
  test (272) stay green — a non-404, non-github failure still hits line 129.

Full `vitest run` before any push, and a live check on the fork deployment:
sign in with a GitHub account that is not a collaborator on a by-email-shared
project and confirm the new page.

## Commits (planned, naturally sized)

1. Propose the plain-language message (this doc).
2. Mark the adapter's repo-404 so the web layer can recognise it (code/status;
   message unchanged) + adapter test.
3. Map a GitHub-sign-in 404 to plain copy in `openProject`, with the lent-token
   refinement + the three view tests.
4. CHANGELOG entry (an interface/behaviour change a user sees).
