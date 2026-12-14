# Tell the manager (and members, in plain words) when a project's lent GitHub access stops working

**Date:** 2026-12-14
**Status:** Proposal; pending review
**Issue:** #364
**Builds on:** #363 (the `config_unreadable_<status>` reason codes), #110 (GitHub App installations — the durable fix, out of scope here)

## Problem

A hosted project that lends GitHub access through the **legacy lent OAuth token**
(`projectGhCred`) had that token go dead for ~50 minutes. GitHub answered 401 when the
server used it to read `.teamctx/config.json`, so the roster could not be read and **every
member was refused** — the reason code was `config_unreadable_401` (#363).

Two things made a transient token failure into an outage nobody could act on:

- **The member is told nothing useful.** `readConfigJson` throws
  "The credential this project lends can no longer read owner/repo (GitHub said 401)."
  (`src/oauth/member-access.js:47`). That is internal wording with no next step; to a new
  member it reads as their own sign-in having failed.
- **The manager is never told, and is the only one who can fix it.** Re-lending from the
  settings page stores a fresh token and clears the failure — but nothing surfaces the
  problem, so a manager only learns of it when a member complains.

This hits members invited by a non-GitHub (Google) address hardest — the exact group
lending exists to serve.

## Why the token died (issue item 3 — answered)

Confirmed from the code, not speculation:

- The lent token stored in `projectGhCred` is a **snapshot of the manager's GitHub OAuth
  access token**, captured at lend time: `token: user.token` (`api/oauth-server.js:1272`).
  The record holds `token` and the lender's identity — **no refresh token**.
- Every manager GitHub sign-in mints a **brand-new** access token with the same `repo`
  scope (`api/oauth-server.js:474–499`).
- teamctx authenticates as a GitHub **OAuth App**. GitHub limits OAuth-App access tokens
  per (user, app, scope set); once the user is over the limit, GitHub revokes the oldest
  token. The lent snapshot is exactly the kind of long-lived token that gets rotated out
  from under us.

So a manager who signs in enough times after lending will have the lent token silently
revoked by GitHub → `config_unreadable_401` → every Google member locked out, until a
re-lend stores a fresh token. That matches the incident precisely (re-lending fixed it).

**There is no refresh token to refresh**, so the durable fix is the GitHub App installation
path (#110): it mints fresh ~1-hour tokens per request and is not subject to the rotation.
That migration is out of scope for this issue. This issue confirms the cause and ships the
detection and messaging that make the failure visible and recoverable on the legacy path;
the root-cause fix stays with #110.

## What changes

### 1. A plain member message (central, one place)

`src/oauth/member-access.js` is the single chokepoint: its `MemberAccessError` surfaces on
both the MCP connect path (`api/mcp/[owner]/[repo].js:274`) and the web sign-in path
(`src/oauth/provider.js:780`, `checkGoogleMemberForResource`), so changing the message here
fixes both.

- For `config_unreadable_*`: "This project's access to GitHub has lapsed, so it can't check
  who is on the team right now. Ask **\<manager\>** to renew it on the teamctx settings page,
  then try again." The manager's address comes from the lent record
  (`projectGhCred.lentByEmail`) — we cannot read the config to find them (that is the thing
  that is failing), but we stored who lent the access. When it is absent, fall back to "the
  project's manager".
- For `not_lent`: keep naming the project side, generic manager ("Ask the project's manager
  to turn on GitHub access in teamctx settings") — there is no lent record to name anyone
  from.

Passing the manager name in means `resolveGoogleMember` reads the lent record's `lentByEmail`
when it builds these two errors (it already fetches the credential via `projectRepoToken`;
it will fetch the record, or `projectRepoCredential` which already returns `lent`).

### 2. Record the failure so the manager sees it

When a read made with the **lent** credential (`via: 'lent'`) returns **401 or 404**, write a
small marker to the hosted store — a sibling key, `keys.projectLentBroken(owner, repo)`,
holding `{ status, at }`. Set it at the hosted callers that read with the lent token and can
tell it apart from the caller's own (`resolveGoogleMember`, and the status build path). Clear
it whenever a read with the lent credential **succeeds**, and on **re-lend / unlend**
(`/settings/lend`, `/settings/unlend`).

Surface the marker in three places:

- **`get_status`** — add `lentAccessBroken` next to `managerGateBroken`
  (`mcp/server.js:~1414`). Unlike `managerGateBroken` (computed from config via
  `isBrokenGate`), this flag needs the hosted store, so the hosted layer injects it through
  the project context the server already threads in; on a clone it is simply absent/false.
  The MCP `get_status` tool description gains a line, as it has for `managerGateBroken`.
- **Project page and settings page** — a banner that states the project's GitHub access has
  lapsed and links to the settings renew action. On the settings page it sits by the
  lend controls; on the project page it is shown to a manager.
- **The manager's next MCP session** — carried by the `get_status` flag above (no separate
  channel needed).

### 3. Answer item 3 in the issue

Post the confirmed cause (above) on #364: the lent token is a static OAuth-App access-token
snapshot subject to GitHub's per-user token rotation, with no refresh token; the durable fix
is #110. No code change for the cause itself under this issue.

### 4. Optional daily sweep — recommend deferring

A once-a-day Vercel cron that probes every lent credential and pre-warns the manager (item 4,
"optional") is a separate moving part — a scheduled job touching every project's credential.
**Recommend leaving it out of this PR** and tracking it as a follow-up, so this change stays
"make the failure visible to the right person" and the first PR is one reviewable idea. Open
to including it if preferred; it would reuse the existing Vercel cron/schedules setup, not a
new runner.

## Scope

**In:** `src/oauth/member-access.js` (messages + manager name), the hosted setter/clearer for
the broken marker (`api/mcp/[owner]/[repo].js` / `api/oauth-server.js` lend+unlend +
`src/oauth/repo-access.js` or a small helper), `src/oauth/kv.js` (the new key),
`cli/commands/config.core.js` / `mcp/server.js` (`get_status` field + tool-description line),
the project/settings page banner (`src/views/…`, `api/oauth-server.js` render path), and tests.

**Out (mention, do not bundle):** the GitHub App migration (#110, the real cause fix); the
optional daily cron sweep (follow-up); any change to how the lent token itself is stored or
rotated beyond clearing/setting the marker.

## Tests

- **Member message:** `resolveGoogleMember` / `readConfigJson` with a lent token that 401s
  produces a message that names the project's GitHub access as the problem and the manager
  (from `lentByEmail`) as who fixes it; `not_lent` produces the generic project-side message;
  reason codes (`config_unreadable_401`, `not_lent`) are unchanged (still safe to log).
- **Manager flag:** a lent-credential 401/404 sets `projectLentBroken`; `get_status` then
  reports `lentAccessBroken: true`; a later successful lent read, and a re-lend, clear it.
- Banner render: the page shows the warning when the flag is set and not otherwise.

## E2E

On a hosted test project that lends access, the lent token is replaced with a revoked/invalid
one; a Google member connect is confirmed to return the plain message, `get_status` to report
`lentAccessBroken`, and the project/settings banner to appear; re-lending a valid token is
confirmed to clear the flag and restore access. Run on the fork deployment before the PR.

## Verdict

Ship items 1–3: a plain member message, a manager-visible flag that persists until access is
re-lent, and the confirmed cause recorded on the issue. Defer item 4 (daily sweep) to a
follow-up, and leave the root-cause fix with #110. This meets the issue's acceptance criteria
without taking on the migration or a scheduler.
