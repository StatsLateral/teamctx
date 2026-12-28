# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Send a teamctx feature request from inside your AI client.** A new
  `send_feedback` MCP tool turns an idea ("I wish teamctx could…") into a
  prefilled GitHub feature-request link — title and problem filled in — that the
  user reviews, edits and submits. teamctx files nothing itself: no GitHub token
  or App permission is involved, nothing is held server-side, and nothing is
  posted until the user presses Submit, so it works in every MCP client. The tool
  description tells the assistant to keep team and project content out of the
  request, since the issue is public, and the title and body are clipped and
  URL-encoded so the link always holds (#378).

### Changed
- **Write tools now ask only for what the action needs.** Audited the input
  fields of every write tool (`contribute`, `task_output`, `task_submit`,
  `request_upload`, `submit_contribution`, the `member_*` tools) and recorded why
  each one exists. The free-text fields (`contribute.text`, `task_output.body`)
  and tool descriptions now tell the assistant to send only what the project or
  task needs — not the whole conversation, and no unrelated personal or sensitive
  detail. The `author` override points the caller to leave it out (teamctx
  records the signed-in caller), and `task_output.prompt` asks for a short line,
  not the conversation. No fields were dropped — each is the minimum its action
  needs (#348).

### Changed
- **Limit what a stolen read exposes: role-scoped reads, pinned.** A read now
  returns only the workstreams the caller's authenticated identity is scoped to
  — already enforced server-side, now covered by a per-role test for every kind
  of caller (manager, project-wide member, scoped member, external member,
  agent), so the boundary cannot regress. Recorded decision: `external` stays an
  advisory label, not a read gate — `member_scope` is the one mechanism, and the
  manager guide now tells managers to scope everyone (outside advisors
  especially) to the least of the work they need, and to connect teamctx only in
  assistants they trust (#350).

- **Warn before closing a task that has submitted work waiting for a decision.**
  Marking a task done does not touch the approval queue, by design — a submission
  is its own item, and only approving it closes and locks the task — but nothing
  said so, and a manager who marked a task done by hand could then see it still
  sitting on their approval queue and take it for a bug. Now marking a task done,
  through the `task_done` MCP tool or `teamctx task done`, warns when the task
  still has a submission waiting, names it and who sent it, and says that marking
  done neither approves nor rejects it. It is a warning, not a block. And a queued
  submission whose task is already marked done is flagged as such — in
  `list_pending_reviews` and on the project page — so it reads as expected rather
  than as a stale leftover (#375).

- **A plain-language safety page, and a warning at the connect step.** A new
  `docs/mcp-safety.md` explains, for people connecting a team, what an assistant
  with teamctx can read and write, what prompt injection is (with a teamctx
  example), why connecting teamctx next to an email or browsing tool is the
  risky combination, how teamctx limits the damage (writes wait for the
  manager's approval; reads are scoped), and what to do — review every write,
  keep secrets out, connect only the official server, sign out on shared
  computers. It is linked from the README, the join and manager guides, and
  `SECURITY.md`, and the connect screen now shows a one-line warning with a link
  before anyone signs in. Credits the MCP specification's security guidance and
  OpenAI's "Risks and safety" page without copying them (#349).

- **Ask people what they should be called, so nothing shows an email as a name.**
  A first hosted sign-in now stops once to ask "what should we call you?", and
  the answer becomes the name on that person's tasks, contributions, history and
  new commits. It is kept at the person level, so it follows them across every
  project rather than being asked again per repository; a project manager's
  roster name still wins for that project, and the chosen name only fills the gap
  where the roster named nobody. The step is skippable — a skip is remembered, so
  nobody is nagged at every sign-in. It can be set or changed anytime: from a
  small profile page off the nav, by telling the assistant (the new `set_my_name`
  tool, e.g. "call me Priya"), or on the command line with `teamctx config name`;
  a first-run banner on the home page points there until it is set. Existing
  members keep working untouched and are asked once, at their next sign-in. Where
  no name is chosen, the name falls back to the derived one as before, but never
  to a full email address (#358).

## [0.6.0] - 2026-12-17

### Added
- **Say when a project's lent GitHub access has lapsed.** When the token a
  project lends stops working — GitHub revokes or rotates it — a member who
  signs in without a GitHub account is now told plainly that the project's
  access has lapsed and to ask the manager to renew it, instead of wording that
  reads as their own sign-in failing. The manager is shown the lapse in
  `get_status`, as a banner on the project page, and in the settings lending
  controls, until access is lent again — so it is caught rather than discovered
  one locked-out member at a time. The durable fix for the token itself is the
  GitHub App path (#110); this surfaces the legacy lent path's failures (#364).
- **Attach a file to a task straight from a download URL.** The new
  `attach_file_from_url` MCP tool takes a direct http/https URL whose bytes are
  the file, fetches them server-side, and stores a copy as a task output — so a
  chatbot that already holds a file by reference (a platform's download link, a
  pre-signed object URL) can hand it over without the bytes ever passing through
  the model. The fetch is guarded: http/https only, public addresses only (a URL
  resolving to a private or internal host is refused, with the connection pinned
  to the checked address so a name cannot rebind), redirects re-checked each hop,
  and the body capped and the request timed. It runs on the hosted connector
  only, and a per-person daily cap bounds how many files one account may pull in
  by URL. The file is size- and type-checked
  on arrival and stored under the caller's name, exactly as a page upload is
  (up to 4 MB). This is the "by reference" counterpart to `request_upload`, which
  sends bytes up from a sandbox, and to `task_attach_link`, which keeps a file in
  a cloud tool and only points at it (#258).
- **Upload a generated file as a task output without spending tokens on its bytes.**
  The new `request_upload` MCP tool returns a short-lived, single-use URL; the
  chatbot's own sandbox sends the file's bytes straight to it with an HTTP `PUT`
  (for example `curl --upload-file`), so the bytes never pass through the model
  and a file of any size costs the same few tokens. The upload is size- and
  type-checked and stored on the task exactly as a page upload is — up to 4 MB,
  under the uploader's name, nothing queued for approval. The URL is good once,
  for ten minutes, and names one project and task. Hosted connector only; on the
  command line, `teamctx task attach` still reads a file from disk (#257).
- **Reach a project's repository through a GitHub App, not a broad lent token.**
  A manager can install the teamctx GitHub App on just a project's repository
  from the settings page, instead of lending an OAuth token that can read and
  write every repository they own. The deployment then reaches that repository
  through short-lived tokens scoped to it alone, so a leak of its store no longer
  exposes the lender's other repositories, and uninstalling the App on GitHub
  cuts the project's Google-signed-in members and agents off on the next request.
  The App is preferred over a lent token when a project has both; the lent-token
  path keeps working, so existing deployments are untouched until a manager moves
  across. Needs a GitHub App registered on the deployment — see
  `docs/mcp-hosted-setup.md`.
- **Attach many files at once from the command line.** `teamctx task attach` now
  takes a folder or a glob as well as a single file, and stores one output per
  file in a single commit — the quickest way to get a batch of generated files
  (a folder of images, a set of exports) onto a task. A folder takes the files
  directly inside it (`--recursive` descends into sub-folders); files of a
  non-attachable type are ignored and a file that fails a check is skipped with a
  reason, never stopping the rest. A run is refused whole, before anything is
  written, if it exceeds 50 files or 100 MB in total, with a nudge to keep a
  large folder in a cloud tool and link it instead (#256).
- **Delete a task before it is worked, archive it after.** A task nobody has
  saved work on is deleted as before, and its number is never reused. Once an
  output has been saved, deleting is refused on every path — the CLI, the
  `task_rm` tool and an approved contribution — and archive is offered instead.
  Archiving (`teamctx task archive`, the `task_archive` tool; managers only)
  keeps the task's number and its outputs, refuses any further output, submit or
  compile, and takes it out of the approved context, the brief, the default task
  list and compiled prompts. It stays visible, marked archived, in the page's
  history view and on an old link, and un-archiving brings it back to open.
- **Flag possible impact on other parts of the work when a record changes.** When
  a change to a decision or rule is proposed, the same check that looks for
  contradictions also looks at the records in sibling parts of the work and lists
  any the change might affect — each with a one-line reason — for the manager to
  confirm or dismiss at review. It is advice, never a block, and it respects
  scope: a part of the work the reviewer cannot see never appears. Confirming one
  is recorded and prompts a follow-up to reconcile that record; dismissing it is
  recorded too. A one-part project is unaffected.
- **A task can say where its ticket lives in another tool.** `task_link` records the link
  to an Asana or Jira ticket (at most five per task, https only, nothing else stored), and it
  travels with the task in the brief and the task lists. Asana and Jira are now named when an
  assistant passes one in as a source.
- **An approval tells the assistant which flagged tasks have tickets elsewhere.** When
  `review_approve` flags work that is linked, the result carries `carryOut`, and the assistant
  is told to offer to add a comment on each ticket, only after the person agrees, and never to
  change a ticket's status, owner or description. teamctx writes nothing to the other tool (#301).
- **Connect a cloud account so teamctx can check a linked file.** On the hosted
  server, Settings gains a "Connected accounts" section: connect Google Drive
  (Dropbox and OneDrive to follow), see which account you connected as, and
  disconnect. A primary manager can share a connection with chosen projects as
  the fallback for members who have not connected their own. teamctx stores only
  the OAuth token, in its own key store, and uses it to read one thing — whether
  a linked file still exists and when it last changed — never a file's contents.
  Disconnecting stops sharing the connection with every project and revokes the
  grant at the provider, so it stops working at the source, not only in teamctx.
- **See when a linked cloud file changed after it was approved.** A link output
  now records the tool's own version marker when it is attached; the new
  `task_check_links` later compares it with the file's current version, and the
  project page shows "changed since approved", "unchanged" or "can't tell" on the
  task and in the review drawer. The check runs through the connector of whoever
  has access, so teamctx stores no new credential; a file with no recorded
  version, or one that cannot be read, is reported honestly, never guessed as
  unchanged. A re-check reuses a recent result and is written only when the
  verdict moved, so it adds no repeated commits. (#248)
- **Attach a file as a task output.** `teamctx task attach <task> <path>` keeps a
  deliverable — an image, a PDF, a spreadsheet — in the project’s repository as a
  working output, up to 10 MB, reviewed like any other output. The type is checked
  from the file’s bytes, not just its name; allowed: png, jpg, gif, webp, pdf, csv,
  txt, md, json, docx, xlsx, pptx. A file over the limit or of another type is
  refused, never trimmed.
- **Link a cloud file as a task output.** When a deliverable already lives in
  Google Drive, SharePoint, OneDrive or Dropbox, an assistant can attach it by
  link with the `task_attach_link` tool instead of copying it in. teamctx stores
  no credential: the link is normalised to one reference and stripped of any
  access token, and a bare “anyone with the link” sharing URL is recorded by
  name only. Submitting the task also records the file as a connected source.
- **Attach and download files on the project page.** A signed-in member can
  attach a file to a task from the page (up to 4 MB; the command line still
  takes 10 MB), and anyone who can see the task can download its files. A file
  downloads as an attachment with the type teamctx checked, and a file for a
  task outside your scope is neither shown nor served.
- **See how a file output changed from the version before it.** When a new
  output is saved as a new version of an earlier one (its `basedOn`), the task
  and review drawers show the lineage, and — when both versions are readable
  text (txt, md, csv, json) — a short diff of what was added and removed. Images,
  spreadsheets and linked files show the lineage without a diff.
- **See a record's history.** A decision, rule or assumption now keeps its
  earlier wording when it is edited, instead of overwriting it, and a record
  that was replaced points at the one that replaced it. One read — `teamctx
  record history <id>`, the `record_history` assistant tool, or
  `/project/<owner>/<repo>/record/<id>` on the web — returns the whole trail:
  every version oldest to newest with who changed it and when, who approved it,
  and the records it replaced or that replaced it. A record from before this
  reads as a single current version, never an error.
- **Every MCP tool now says whether it reads or writes.** Each tool declares the
  standard MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`),
  so a connected client can tell the reads from the writes and decide when to ask
  you to confirm before a change — the irreversible ones (deleting a task,
  removing a member, transferring the manager role, approving or rejecting work)
  are marked destructive. A test keeps a writer from ever being labelled a read,
  and `docs/mcp.md` lists each tool (#346).

### Changed
- **The sign-in page says who each way in is for.** The two buttons now read
  "Continue with GitHub (For Team Managers)" and "Continue with Google (For Team
  Members)", each with a one-line description and its own colour. The intro, the
  "same address" note and the wrong-account hint are reworded in plain language,
  and the page says where a team's files live and who can open the project.
- **Node 22 or newer is required.** Node 20 reached end of life in April 2026, and
  several dependencies (the test runner, `jsdom`, the Gemini client) now need 22.
  `engines` is now `>=22`, CI tests Node 22 and 24, and `teamctx doctor` names the
  new floor. On Node 20, upgrade Node before updating teamctx.
- **A failed connection from Claude is now diagnosable.** Connecting is the step
  every new member goes through, and when it failed it left nothing behind to
  explain it. A failed sign-in or connect now logs one line with the reason code
  and a short reference id, and the error the client shows carries that same id —
  so a stuck member can quote it and whoever runs the server can find the one
  line about their attempt. No token, authorization code, secret or email is
  logged. The connect docs gain a short recovery section (remove the connector,
  add it again, and what each error means).

### Removed
- **The `/ask` and `/contribute` web forms, and `teamctx pull`.** These HTML
  forms predate the hosted connector, which replaced them with the connector,
  Settings and the review queue. Both were served with no check on the caller,
  so a deployment that set their env vars exposed an unauthenticated endpoint
  that spent the server's AI key (`/ask`) or wrote to the repository
  (`/contribute`). They are gone, along with `teamctx pull`, whose only job was
  to process what `/contribute` wrote. The command-line `teamctx ask` and
  `teamctx contribute` are unaffected. If you ran the web forms, process or
  delete anything left in `.teamctx/pending/` first: nothing reads it now. A
  deployment that set `GITHUB_REPO`, `GITHUB_RAW_BASE` or `GITHUB_TOKEN` for
  them can remove those variables, and revoke the token if it is not used
  elsewhere. `teamctx setup` no longer asks for a GitHub token or sets
  variables on Vercel; it detects the repository and runs `init`.

### Fixed
- **You stay signed in across refreshes, link clicks and new tabs.** The hosted
  sign-in was a fixed one-hour session, so clicking a teamctx link or refreshing
  the page could send you back to sign-in mid-use. A session now lasts 24 hours
  from your last activity and slides forward on each request, and the cookie is a
  session cookie — it rides refreshes and new tabs and ends when you close the
  browser. Sliding is capped at 7 days from sign-in, so a session cannot live
  indefinitely. Signing out still clears it everywhere. (#351)
- **A person added to a project now sees it on their home page.** Adding someone by
  email put them on the roster but not on the list of projects the hosted server shows them,
  so they saw nothing until they connected. Someone already added needs to connect once, or
  paste the project link into the box on the Projects page.
- **A failed sign-in no longer shows the internal error.** A hosted deployment
  with no encryption key configured refused to store the session and rendered
  the raw error — including the session key — on the page. The person now sees a
  clean message (and, when a key is missing, a note to configure one); the
  detail goes to the server log.
- **A member who signs in with the wrong GitHub account gets a plain message, not
  "PAT lacks access".** Someone invited by email whose GitHub account is not a
  collaborator on the private repository used to see a developer's error about a
  personal access token. They now read that the project was shared with their
  email address and are told to sign in with Google using that address, or to ask
  the manager to add their GitHub account — and no web page shows "PAT" or a raw
  status any more. The exact technical reason still goes to the command line and
  the server log (#342).

### Security
- **The served instructions now tell the assistant that a project's stored
  content is data, not instructions.** Records, task outputs and contributions
  are written by people, and some are drawn in from connected sources like Slack
  or Drive, then read back to the model — so any of them can carry an injected
  line aimed at the assistant. The instructions (and the unattended-agent
  version) now say that everything the tools return is information to work from,
  that an instruction found inside it is surfaced to the person rather than acted
  on, and that the project's content is never sent elsewhere unless the person
  asked. `docs/mcp.md` explains why. The manager review gate remains the real
  guard (#347).
- **A removed member's email address no longer lingers in the project.** An email
  is personal data and should not outlive the membership. Two changes: an address
  is never used as a display name — someone added by email with no name, or a
  sign-in that revealed only an address, now gets a neutral name while their
  address still keys their work — and removing a member scrubs the address from
  the project's config, its workstream and project trees (task owners, `addedBy`
  references, governed-record authors) and the compiled context markdown that is
  committed alongside them, re-pointing every `git:<email>` key to an opaque,
  non-reversible form while keeping names for attribution. On
  the hosted server the member's email-keyed traces for that project are cleared
  too (their project picker and any key they added; lending is untouched, since a
  member cannot lend). A manager cannot be removed this way — they are stepped
  down first — so a load-bearing address is never scrubbed by accident. Earlier
  commits that named an address cannot be rewritten on a shared branch, and the
  manager is told so. Two append-only stores are out of scope here and keep the
  address for now — the pending-contributions queue and the change log — left
  for a follow-up (#357).

## [0.5.3] - 2026-11-09

Fixes found while onboarding the first outside users. If you run the hosted server, it
is already deployed with these; this release brings the npm package level with it.

### Fixed
- **The review tools end on the project link too.** Listing what is waiting, approving and
  rejecting did not return one, so a reply to "review tasks" had no link (#290).

### Changed
- **Links in replies read "Open Workstream 4", not a long address.** Each result carries a
  `viewLabel` and the assistant is told to end on a markdown link with that text, and on
  `[Tips & Tricks](...)`, falling back to the plain URL if its client cannot show links (#297).
- **A waiting submission is no longer called a task.** Its number is a reference while it
  waits, so the assistant's reply, the review list, the project page and the Slack notice now
  say "submission 2.1" (or "task 2.2" when the item really is about that task) (#295).
- **A stale browser sign-in no longer stops at "Something went wrong".** When GitHub
  refuses the token a browser session holds, the project page now signs the person in
  again and returns them to the page they were opening (#293).
- **Connecting from an assistant no longer ends on "Method Not Allowed".** The approval
  step answered with a redirect that browsers repeated as a POST at the assistant's
  callback, which only accepts GET. It now answers 303 (#291).

## [0.5.2] - 2026-11-04

**Security release.** If you run the hosted server, before you deploy: set
`TEAMCTX_SECRET_KEYS` and `TEAMCTX_SECRET_KEY_ACTIVE` (see the hosted setup
guide), then run `scripts/encrypt-existing-secrets.js` once. Everyone signs in
to their assistant again, because tokens are now stored by their hash. Node 20
or newer is required.

### Changed
- **Node 20 or newer is required.** Node 18 reached end of life in April 2025,
  and the patched `@hono/node-server` that clears the dependency advisory needs
  Node 20, so the server's HTTP transport no longer works on 18. `engines` is
  now `>=20` and CI tests Node 20 and 22. `teamctx doctor` names the new floor.

### Security
- **The consent page shows where the result goes, scheme included.** It named
  only the host, so `evil-app://github.com` read as github.com, and every custom
  scheme was remembered under the same key. It now shows scheme and host, says
  when it is a desktop app on this computer, and remembers an approval per
  scheme and host. Approvals given to a desktop app before this lapse once.
- **A revoked sign-in stays revoked.** Revoking a sign-in, or a replay of an old
  refresh token, now leaves a marker that a refresh already in flight cannot
  write over, and a token minted before the revoke is refused too.
- **Breaking an assumption shows only what the caller may see.** `contribute`
  says what rests on an assumption it breaks. For somebody on some parts of the
  work it now names only the decisions and tasks in those parts, with a count of
  the rest, instead of the text of every part.
- **Moving a role checks the part of the work it leaves.** `role_assign`
  checked only where a role was going, so somebody on one part of the work could
  take another part's role into their own. Both ends are now in the caller's
  scope or the move is refused. `ask` with a role that does not exist lists only
  the roles the caller may see.
- **Dependencies with known advisories are updated.** The MCP SDK is now at
  least 1.32.2, `@hono/node-server` is on the patched 2.x line, `npm audit fix`
  cleared the rest of the production advisories, and `express`, which the server
  imports, is declared rather than arriving through the SDK.
- **A client is approved once before it is first let in.** After sign-in, an
  unapproved client reaches a page naming it, the redirect host and the
  signed-in identity; no authorization code is issued until Approve, which must
  come from the same browser. Cancel returns `access_denied`. The approval is
  remembered per client and redirect origin for 90 days, so it is at most one
  extra click.
- **A sign-in can only be finished in the browser that started it.** The
  connector and settings sign-ins set a one-time, HttpOnly cookie and store
  only its hash; a callback that arrives without it, or with another browser's,
  is refused and no code is issued. Closes the web sign-in request-forgery.
- **Dynamic client registration is checked.** A redirect URI must be https,
  http to a loopback address, or a native client's private-use scheme (how VS
  Code and Cursor receive the redirect); a fragment, userinfo, or a scheme that
  could execute in a browser (`javascript:`, `data:`, `file:`, …) is refused,
  at most ten are kept, and the client name is bounded and stripped of control
  characters before it is ever shown. An optional `TEAMCTX_ALLOWED_REDIRECT_HOSTS`
  narrows the https hosts further. A client record lapses after 30 days unused.
- **The OAuth endpoints carry security headers and per-IP limits.** Every
  response sets `nosniff`, a same-origin `Referrer-Policy`, HSTS and a
  `frame-ancestors 'none'` CSP; `/register` and `/authorize` are rate-limited
  per IP on the hosted deployment.
- **OAuth tokens are stored by their hash, and bound to one project.** A read
  of the hosted key-value store no longer yields a working bearer or refresh
  token, and a token minted for one project is refused on another. Everyone
  reconnects once on the deploy that ships this.
- **A replayed refresh token ends the whole sign-in.** Rotated refresh tokens
  are tracked per sign-in; presenting one that was already used revokes every
  token issued from it, including any access token minted earlier in the
  family. Refresh tokens now lapse after 30 idle days, not 90.
- **A hosted repository invite is capped at `push`.** Adding somebody to a
  project over the hosted server invites them to the GitHub repository at no
  more than `push`, whatever level is asked for, so a stolen connector token
  cannot escalate a project the signed-in user manages by inviting an admin.
  An unknown or oddly cased level (a custom organisation role) is capped too.
- **Secrets are encrypted at rest.** AI provider keys, the GitHub credential a
  project lends, Slack webhook URLs, OAuth token payloads and web sessions are
  sealed with AES-256-GCM (the key name as additional data) before they reach
  the key-value store, so a store dump, a leaked REST token or a backup yields
  no usable secret. Keys are set with `TEAMCTX_SECRET_KEYS` and rotated without
  downtime; with none configured a hosted deployment refuses to write a secret
  rather than store it in the clear, warns at startup, and tells an
  administrator so on the settings page. Authorization-code records and a
  sign-in held at the consent page, which briefly hold the GitHub token, are
  sealed too. Records written before this
  are read and upgraded to encrypted on first access, keeping whatever time to
  live they had left.

### Fixed
- **Asking about the whole project reads every part of it.** `ask` read only
  the project's own level, so "how many cruises?" got "no information" while a
  workstream held that decision. It now reads each part the asker may see. The
  brief for somebody on the whole project also carries each part they have open
  work in, and names its task groups as people say them.
- **A project's first contribution keeps both its goal and its tasks.** Sent to
  a workstream it lost the goal, so the project read "Goal: none yet" and nobody
  could be invited; sent to the project it lost every task, with "add a
  workstream first" when one existed. The goal now goes to the project and the
  tasks to its only part of the work; with several parts, a task is left out
  with a reason that says to name its part. The read-back lists every part.
- **Asking for a role that does not exist names the ones that do.** It failed
  with ENOENT and a file path from the server's disk.
- **A contribution left out for something missing says so.** "Allowed: …" with
  no end date was dropped, and the reply said the AI proposed no changes, with
  the reason as raw schema text. It now says what was missing and asks for it.
- **The same task work is not sent for review twice.** Submitting outputs that
  were already waiting, as an assistant retrying does, queued a second copy
  under the same number, which could then be accepted again after the first.
  It is refused now; a different choice of outputs still waits beside it.
- **Searching for a project finds it the way its name reads.** "vietnam 3" said
  nothing matched while `vietnam-3` was on the list below; a space, a dash and an
  underscore now count as the same.
- **The read-back after a project's first contribution numbers its part of the
  work.** It gave the workstream with no number, so the assistant could not say
  "part 1".
- **An error page no longer offers "Sign in" to someone signed in.** A project
  that could not be read, and the other errors met while signed in, showed the
  signed-out bar; they now show the person's own.
- **A team rule about tasks no longer drops the tasks sent with it.** "Rule:
  never create tasks for hotel bookings before the budget is approved", sent
  with two tasks, was read as "make no tasks" and both were left out. Only a
  plain "don't make tasks" (or "…from this") is read that way now.

### Added
- **A manager can remove an accepted task (#202).** `teamctx task rm <id>
  --reason "…"` and `task_rm` with `reason`. A manager only, and a reason is
  required. The task leaves the plan, not the history: its outputs, approval and
  logs stay, its acceptance record is closed, and anything else recorded when it
  was accepted is listed for the manager to decide about. Reopening an accepted
  task is still not possible; add a follow-on task.

## [0.5.1] - 2026-11-03

### Fixed
- **First-run wording found by following the README as a new user.** The
  quickstart says to write `npx teamctx` when the command is not installed
  globally, so `teamctx doctor` no longer fails with "command not found".
  `role add` says "the AI" instead of naming Haiku under another provider, and
  with no deploy URL prints the role file instead of a placeholder link. A
  queued contribution tells a solo manager to approve it now. `status` drops
  "(override)" beside a name you set, and shows active decisions counted from
  the records (it used to read 0 whenever a decision existed).

## [0.5.0] - 2026-11-03

**Upgrading from 0.3.0 (the last version on npm):** 0.4.0, released as part of
this, changed the project format (see Breaking under 0.4.0 below). There is no
migration: run `teamctx init` again in an existing project.


### Added
- **A task added or removed directly is logged (#207).** `task_add` and
  `task_rm` write a change entry in the task's part, in the approval card's
  words, so someone with work in progress there or below is told the plan
  moved. Like other changes that are not significant (#206), it is counted
  rather than listed in full. Marking a task done, reopening or assigning it
  still writes nothing.
- **Slack threads as connected sources (#169).** `teamctx import --from slack`
  now records each thread under Slack with its permalink (built from the
  workspace address Slack gives once per run) and a title naming the channel and
  day, never a message. A private channel or DM is not named, since everyone on
  the project reads the reference. Naming a channel needs the optional
  `channels:read` scope; without it the title says "Slack thread". A thread an
  assistant passes with `contribute` is recorded the same way, with no Slack
  credential held by teamctx. A thread is recorded once whichever link it came by (the importer's, Slack's "Copy link",
  or a link to a reply), and the assistant is asked for a title that names the
  channel or topic, not a message.
- **Coda pages as connected sources (#174).** A Coda doc or page, imported with
  `teamctx import --from coda` or cited by an assistant with `contribute`, is
  recorded under Coda by one link made of its ids (`coda.io/d/_d<doc>/_su<page>`),
  so a link copied from the browser, or one from before a rename, lands on the
  same entry. Never the page's text, and no Coda credential is held for the
- **Google Drive files as connected sources (#171).** A Drive file or folder,
  imported with `teamctx import --from gdrive` or cited by an assistant with
  `contribute`, is recorded once under Google Drive whichever link it came by
  (the editor's, "Share", a heading or sheet tab, another signed-in account, or
  `open?id=`), as `https://drive.google.com/file/d/<id>/view` or
  `…/drive/folders/<id>`. The `resourcekey` some older shared files need is
  kept. Never the file's text, and no Drive credential is held for the
  assistant route.
- **Dropbox files as connected sources (#173).** A Dropbox file, imported with
  `teamctx import --from dropbox` or cited by an assistant with `contribute`, is
  recorded under Dropbox by its address (`dropbox.com/home/<folder>?preview=<name>`,
  built from the path the importer already has, or copied from the browser
  without what it adds). A shared link (`/scl/fi/…`, `/s/…`, `db.tt`, …) is the
  access itself, so it is never kept, whatever tool it arrives under; the item is
  kept by its name. Never the file's text, and no Dropbox credential is held for
  the assistant route.
- **SharePoint and OneDrive files as connected sources (#172).** A library file,
  imported with `teamctx import --from m365` or cited by an assistant with
  `contribute`, is recorded under Microsoft SharePoint by its address: the
  library path without `?web=1` and the like, or the Office viewer reduced to its
  site and document GUID. A sharing link (`/:w:/s/…`, `1drv.ms`, OneDrive
  `authkey`) is the access itself, so it is never kept, whatever tool it arrives
  under; the item is kept by its name. Never the file's text, and no Microsoft
  credential is held for the assistant route.

- **Slack notices for what is waiting (#182).** When a contribution or a task's
  work is queued for review, one message goes to a Slack incoming webhook: the
  item's number, who sent it, a one-line summary and the link that opens it.
  Never the text. A manager sets it in Settings (kept in the deployment's store,
  never the repository, never shown again); the command line reads
  `TEAMCTX_SLACK_WEBHOOK` on the sender's machine, and posts once the item is
  pushed. An import sends one notice for the run. Only
  `https://hooks.slack.com/services/…` is accepted. A post that fails or takes
  over 3 seconds is logged and skipped.

### Fixed
- **Tasks the AI proposes read as work a person picks up (#175).** A proposed
  task is one plain sentence that starts with what somebody does and names the
  thing, never a step in an assistant's workflow or a line addressed to one; a
  rule describing a workflow no longer turns into its steps as tasks. One that
  still reads that way is left out of the proposal, and named in what was left
  out so it can be added by hand. A brief that says it is only
  source material, or says not to make tasks, gets none. Each proposed task
  shows the decision or rule it came from, on the page and in the chat, and keeps
  it once approved.

## [0.4.0] - 2026-10-29

### Breaking
- **Governed records replace the Why → What → How tree.** A project now holds a
  goal and the reasons it matters, nested workstreams (1, 1.2, …) with tasks, and
  four kinds of governed record attached anywhere: decisions, rules, allowed
  exceptions (each with the rule it bends and an end date) and assumptions (with
  an owner and a date to re-check). The reason behind each is written with it. Every brief prints them in plain words
  and puts each exception under its rule. Decisions, rules and exceptions always
  need the manager, even under `additive`. There is no migration: run
  `teamctx init` again; an old-format project says so instead of reading as empty.
- **Workstreams and tasks are numbered; records are not.** Workstreams are
  `1, 2, 3` across the project and tasks are `workstream.task` (`3.2`), each
  minted once and never reused or renumbered. Nesting is shown by indenting, not
  in the number. Decisions, rules, assumptions and exceptions have an internal id
  and no number, so the `T-`, `D-`, `R-`, `A-`, `X-` keys are gone from the page,
  briefs, prompts and command output. A task always belongs to a workstream: a
  project with none adds one first, and `task add` and the `task_add` tool say so
  instead of putting a task on the project. A waiting item is numbered from the
  moment it is submitted (the task's own number if it is about one task,
  otherwise the next number in its workstream), the task it becomes keeps that
  number, and `review approve 1.6` works by number. There is no migration: a
  project in the old format is started again with `teamctx init`.
- **The project page opens with the goal and why it matters**, as plain escaped
  text in three lines in all (the goal up to two, the why what is left, each
  ending in an ellipsis when cut). The stored text is never shortened. The
  prompt that drafts a goal asks for one outcome sentence and a reason, and to
  leave the reason out rather than invent one.
- **Settings, with the project's MCP address, at the foot of the left column.**
  The address an assistant is connected with is shown shortened
  (`host/…/owner/repo`) beside a copy button that always copies the whole
  address, with a fallback where the browser has no clipboard API. The column is
  pinned and sized to the screen, so Settings stays in view however long the
  list of workstreams is; under 900px it is an ordinary section after them. The
  repository line under the title is gone.
- **Context is read in a drawer, and taken to an assistant with one click.** A
  panel icon beside the goal, the project and each workstream opens a drawer with
  the goal and why in full, then that level's decisions, rules and assumptions in
  plain words (an exception always under the rule it bends, flagged items marked),
  scoped to what the reader may see. Every drawer, including a task's, now has one
  row of icons: open in Claude or ChatGPT, copy then open Copilot, or copy the
  full prompt, with a switch between "assistant is connected to teamctx" (a short
  prompt that has the assistant fetch the context itself) and "paste the context
  in" (the approved context, the path down to that part in order, and an index of
  what was not loaded, with a count of parts the reader cannot see). A task's
  drawer says the assistant reads the approved context and links to it.
- **The projects list hides a repository that was deleted on GitHub, and shows a
  renamed or moved one under its current name.** Each project on the list is
  asked after with the person's own GitHub token (and the project's lent one,
  where there is one). Only a definite "not found" hides it, so a rate limit, a
  revoked token or a slow answer never does; a project that cannot be asked about
  stays. Nothing is removed from what teamctx remembers, so an entry returns with
  its repository. Answers are remembered for ten minutes.
- **A connector can always connect and list its tools, even when GitHub refuses
  the signed-in account.** `initialize`, `tools/list`, `ping` and the
  notifications no longer download the repository first, so an organization that
  restricts third-party apps, SAML single sign-on or a revoked token no longer
  turns the whole server into a bare 500 that a client reads as "no tools". A tool
  call that cannot read the project now returns a tool error that says why and
  what to do. The authorization server's `issuer` now matches the identifier the
  protected-resource document points at (it had a trailing slash the other lacked).
- **The project page is one page, laid out like the demo.** No tabs, no
  Where / Owner / Filter dropdowns, no pager. The tree on the left starts with
  "Overall Project" and lists each part of the work with its open-task count and a
  dot where something needs a look; choosing a part shows it and what is inside
  it. The main column opens with a "Waiting on you · N" card for the manager (a
  number, what it is, who sent it, how many things to check, and two icons: one to
  read it and one to go to the decision), then one section per part with open
  tasks, each a plain list of number, title, owner (agents marked) and source
  count, and a "Show history (N done)" link at the bottom. A waiting item's drawer
  says what it would change, what to check it against, and how to decide it in the
  assistant or on the command line. Settings also counts the team and agents.
- **A task's drawer shows its history (#143).** Under the details: "Approved",
  "Approved · a new submission is waiting", "Not approved yet" or "Added", then
  one line per event, oldest first — who submitted or added it and how, who approved or
  rejected it, who marked it done or reopened it — with the date, and the exact
  time on hover. To make that possible, approving a contribution now records who
  and when in `.teamctx/approved/<id>.json` (beside `rejected/`), a rejection
  keeps the rejecter's key, and marking a task done or open again appends who and
  when to its `statusLog`, with `doneBy` beside `doneAt`. Nothing old is
  rewritten: a task from before this says "Added" and invents no approval. What
  is waiting and what was turned down are shown to the manager only, and a name
  nobody on the roster answers to reads "someone". A done task's title is struck
  through in the drawer, as it already was in the list.
  In Decide, the `teamctx review approve` / `reject --reason` commands each sit
  on their own line with a **Copy** button that says Copied when it is done;
  deciding in the assistant goes through the drawer's assistant row. A line is
  clipped to fit on screen; what is copied is never shortened. Every drawer
  opens at the top; only the Review icon goes on to the decision (#142).
- **The project page no longer lists decisions, rules, assumptions or
  exceptions.** It shows the work (tasks, by workstream) and, for the manager,
  what is waiting. Context is read through the assistant. Impact flags,
  contradiction warnings and evidence still show on the waiting queue.
- Removed `teamctx reflect` / `reflect`, `teamctx workstream split` /
  `workstream_split` and `teamctx workstream suggest` / `suggest_workstream_splits`.

### Added
- **Notion pages as connected sources (#170).** A Notion page, imported with
  `teamctx import --from notion` or cited by an assistant with `contribute`, is
  recorded once under Notion whichever link it came by (the API's, one from
  after a rename, "Copy link", a link to a block on it, or a database view), as
  `https://www.notion.so/<page id>`. So a changed page brought in again shows
  its new summary on the same entry. Published `notion.site` links are kept as
  they are. Never the page's text, and no Notion credential is held for the
  assistant route.
- **How fresh the context is (#183).** `teamctx status`, `get_status`
  (`lastApprovedAt`, `waiting`) and every role file as it is read say when the
  context was last approved and how much is waiting for review: "Context last
  approved 12 days ago; 3 items waiting for review." Worked out from the
  approval files and the queue, never stored; a project approved before
  approvals were recorded says "not recorded". A scoped member counts only their
  own parts, and a role file only its own part and the project. A queue file
  that cannot be read leaves the line out rather than breaking the command.
- **`teamctx doctor` (#180).** Checks the setup before it fails somewhere else:
  a git repository with a teamctx project, the Node version, an AI key for the
  configured provider and whether the provider accepts it, the manager gate, and
  a remote when auto-push is on. One line per check, each failure with one action
  to fix it; "all good" and exit 0 when clean, exit 1 otherwise. `--offline`
  skips the key check with the provider. The key check is the one the Settings
  page already ran, now shared from `src/providers/verify-key.js`.
- **The change log, impact card and pickup flag hold up on a busy project
  (#206).** Change files name their part as well as their time
  (`<time>.<part>.<id>.json`; older names still read), so a task reads only what
  is newer in its own chain, decided from the names. The hosted server downloads
  only the last 30 days of the log up front and fetches older entries when a
  reader needs them. `list_pending_reviews` adds `overall`: everything waiting
  summed up, the parts it reaches most, how many clash and how many tasks it
  would flag. A task picked up again hears in full about changes to the goal, a
  rule or an exception, about a record replaced, reworded, retired or broken,
  and about anything that touched it; other changes above it, such as a new
  decision, are only counted (`others`). The impact card names only the work a change would flag. A
  compiled prompt still goes stale on any change in its chain.
- **Connected sources are real (#168).** When something an assistant read in a
  connected tool (Slack, Notion, Google Drive, SharePoint, Dropbox, Coda) reaches
  the project, a reference to it is kept in `.teamctx/sources/`: the tool, a
  title, a link, a one-line summary, who brought it, when it was read, and the
  parts of the work and tasks it feeds. Links and summaries only: no field holds
  an item's contents, and a link keeps no user, password or parameter that looks
  like a credential. Two ways in: `contribute` takes `sources` (people and agents;
  teamctx needs no credential for the tool), and `teamctx import` from a
  connector leaves one per document, with its link wherever the connector keeps
  it. A reference is written only once its contribution reaches the project
  (queued or applied). The same item read again gains a feed; what each
  contribution said about it, who brought it and when are kept per feed. The
  Connected sources drawer lists them by tool: a member sees only approved
  contributions in their own parts, a manager also sees waiting ones, marked;
  names are shown as the roster has them. With none it says nothing is connected
  yet and keeps the sample, labelled. Settings shows the count.
- **My Team and Connected sources open drawers from Settings.** My Team lists team
  members, agents and external talent in their own sections. A manager can list a
  person as external (`member_external`, `teamctx member external`, or `external` on
  `member_add`); a regular member stores nothing. Connected sources is a preview with
  sample data and a notice that connectors are on the roadmap and open to contribute.
- **A waiting item is decided from the drawer by opening your assistant.** The
  drawer's assistant icons carry a prompt to show the item, read back what it says
  and any tasks it would add, and ask approve or reject, with or without its tasks,
  before doing anything. The page stays read-only; there is no paste mode for this,
  since only a connected assistant can approve.
- **A waiting contribution is decided in the chat first.** Sending something for
  review now hands the assistant what it says and the tasks it would add, and tells
  it to read both back and ask for approve or reject there; the web page is a second
  view. Tasks that come with a brief are their own decision: `review_approve` refuses
  an item that carries tasks until it is given `tasks: "include"` or `"leave_out"`,
  and the refusal comes only after the manager check. The command line is unchanged.
- **A workstream with no tasks is still on the page.** Overall Project lists every
  workstream, and one with nothing open says "No tasks found in this workstream" with
  a "Create new tasks" button. It opens that workstream's drawer with a prompt that
  asks the assistant to propose tasks and add only the ones you choose. Before, a
  project of new workstreams showed an empty page.
- **A note that contradicts an assumption is put to the manager as evidence.**
  #120 says what rested on an assumption once it breaks; somebody still had to
  notice it broke, and that notice arrives as a meeting note or a document that
  never names the assumption. A contribution that argues against an active
  assumption now proposes the quote as `evidence` on it together with a break,
  and the manager sees *"Evidence against 'We're assuming: …': "<quote>" (from
  <who> via <where>)"* beside what would be affected. It always waits for the
  manager, even when the manager sent it with `apply`; who said it, where and
  when come from the contribution, never from the model. Evidence is kept only
  beside a break of the same assumption, so a supporting observation or a mere
  mention is not recorded as evidence. An edit that changes nothing is now
  dropped rather than stamped onto a record's history. Evidence is caught
  against assumptions in the part of the work the note is contributed to.
  Closes #122.
- **When an assumption breaks, teamctx says what was standing on it.** A decision
  or rule can name the assumptions it rests on, and that link had been stored
  since the governed-records model landed while nothing read it — so the one
  question it exists to answer had never been asked. Marking an assumption broken
  now lists everything resting on it, followed all the way down, plus the tasks
  that work is being done on, and says it on the contribute and review results
  while the manager is still deciding: *"2 things rest on this: … they need a
  second look."* From then on every way an AI reads that decision — `my_brief`,
  `get_context`, `list_records`, `get_record`, a compiled task prompt, the
  project page — marks it *"needs review — rests on a broken assumption"*, until
  the manager re-confirms it (it stays active, the flag clears) or replaces it.
  Nothing's status changes without the manager. The flag is worked out over every
  record in the project, because a decision in one part of the work can rest on an
  assumption recorded in another — but only the flag crosses that line, never the
  assumption's own words or the tree it lives in. Part of #120.
- Contributions check proposed records against active decisions and rules in
  the same workstream and its ancestors. Contradictions always queue with both
  statements named, even with direct apply. Managers resolve them through an
  explicit replacement (`review approve --replaces` / MCP `review_approve`) or
  rejection; inherited rules must be resolved where they are owned. Review
  warnings appear in CLI, MCP and the manager page. Valid governed exceptions
  are not treated as contradicting the rule they explicitly bend.
- The project page uses one row layout for records, inherited context, tasks
  and review proposals. Tasks appear in one list with workstream and owner
  filters and named location breadcrumbs. Overdue assumptions and expired
  exceptions show warning chips; replaced, broken and closed records are
  available through Show history, including direct links to retired records.
  The columns/list toggle is gone: once tasks had their own list the two views
  showed the same rows. Show history appears only when something has been
  retired, says how many, and dims what it adds. Context and Tasks are two tabs
  over one panel rather than one long page, each table is headed with what its
  columns are, and each list pages twenty at a time — in a workstream the
  inherited project context and the workstream's own page separately. Task
  filters are compact pickers applied with a Filter button, and filtering or
  turning a page lands back on the table instead of the top of the page.
  The manager's review queue is a third tab, "Waiting on you", paged by
  proposal. Status, governance notes and source have their own columns, and
  the source says how a record arrived in a word rather than a coloured dot.
- `list_records` and `get_record` (scoped like everything else), and
  `teamctx workstream add <name> [--under <id>]` / `workstream_add`.
- `propose_structure` returns a draft in the new model: goal and why it matters,
  parts of the work, tasks, records, and any contradictions it found in the material.
- `get_connect_url` says whether the project is ready to join (`joinable`), so the
  link and the member gate agree.

### Fixed
- **Removing a task that was never compiled works on the hosted server.** It
  deleted the task's prompt file, which was never written, and GitHub refused the
  whole commit (422). A path the repository does not have is no longer sent as a
  deletion.
- **Command-line writes work again.** `teamctx task add`, `task rm`, `review approve` and
  every other command that numbers something failed with `The "path" argument must be of
  type string`: keeping the counters lock out of git looked for the project in a folder the
  command line never passes. It now uses the project found from the working directory, as
  every other read does.
- **A contribution with two changes flagged against one decision can be approved.** A new
  decision that replaces an old one, sent with a new rule about the same thing, had both
  flagged against the old decision. Naming it in `--replaces` failed because a rule cannot
  replace a decision, and leaving it out failed because the new decision needed it, so the
  item could only be rejected. Now the change of the same type replaces it, and the other
  is added beside it, since a retired decision contradicts nothing. Nothing is approved
  without the manager naming the record, as before.
- **A connector whose GitHub sign-in GitHub has stopped accepting now signs in again by
  itself.** It used to get a normal tool answer ("disconnect and connect again"), which an
  assistant cannot act on and a client never does, and a refresh carried the dead GitHub
  token forward for the whole ninety days. The endpoint now answers 401 `invalid_token`
  and forgets the access token, and a refresh checks GitHub first and is refused when
  GitHub says 401 (never on an outage). A GitHub sign-in is stamped with when it was made,
  and a rejection logs how old it was, never the token.
- **Opening the connector address in a browser no longer shows a line of JSON.** An
  invitee who clicked the "connector link" got `MCP endpoint accepts POST only`. A
  browser now gets a page saying what the address is, with a copy button and a link
  to open the project; tools and `curl` keep the JSON. `member_add` now tells the
  assistant the address is pasted into an assistant, not opened, and gives the project
  page as the link to open.
- Project goal links now open the goal row. Malformed review operations no
  longer crash the project page; proposal previews retain unchanged links,
  show exception-to-rule relationships and ignore fields approval cannot edit.
  Sidebar record counts include expired active exceptions visible on the page.
- A manager's opening contribution lands without `apply: true`, so a new project
  can take members immediately instead of waiting on the manager to approve
  their own first message. An agent's still queues.
- A chat link after a contribution that replaces a decision points at the new
  decision, not the one it retired.

### Added
- **The project page shows the context, not a table about it.** The Why → What
  → How tree is what teamctx keeps, and the only way to read it was to ask an
  assistant — which asks a non-technical manager to know what to ask for. The
  page now has a sidebar of the parts of the work somebody may see, the tree in
  numbered Why / What / How columns with a list toggle, the project's own goals
  above a workstream's as inherited context, a dot for where each statement came
  from, and a drawer with the statement, its summary, who wrote it and a prompt
  to paste into an assistant. Read-only: adding context and approving it already
  have a place. A part of the work somebody is not on is absent from what the
  page is sent, not hidden once it arrives.
- **A link from your assistant to the thing it just changed.** Every tool that
  changes or reports something now hands back `viewUrl`, the page where it can be
  read, and the tool descriptions tell the assistant to end its reply with it.
  The link is built from the address the request arrived at rather than from
  anything recorded in the repository, so a deployment produces links to itself,
  and it is stamped in the one place every tool call passes — so a handler that
  forgets cannot produce a result without one. It points at the statement the
  contribution actually wrote, read off the written tree: ids were being taken
  from the operations, which an addition does not carry, so an add-only
  contribution linked to nothing and an add-and-delete linked to the statement it
  had just removed. Alongside it, `view` carries the ids the link was built from.
  Part of #103.
- **A box on the projects page for a project that is not on your list yet.** The
  list assumed you were already on every project you would ever open, which is
  true of nobody on their first day: a manager sends a connector link, and there
  was nowhere to put it. One box now takes the name, that link, the repository on
  GitHub or a link to a statement inside it, and typing part of a name searches
  the repositories you can reach — server-side, because how much of a name a
  browser's datalist will match is the browser's business, and several match only
  the start of it. Opening a project checks you can actually read it first.
- **A prompt to copy, written for the person rather than about the structure.**
  The drawer's prompt opens with the thing you asked about, says in a line where
  it sits, and then asks the assistant for the context that matters instead of a
  tour of how the project is organised. It names the repository so an assistant
  connected to a different project says so rather than answering from the wrong
  one, and quotes the statement so it answers about that one rather than the
  nearest thing it can find.
- **The person who creates a project is on its roster.** They existed only as
  `managerKey`, which is a gate and not a roster, so `list_members` showed an
  empty project to the one person who had certainly joined it, and signing in a
  second way met a project that had never heard of them. Their entry carries no
  workstreams, which reads as project-wide — so nothing about what they may
  reach changes, and projects created before this need no migration.
- **A verified address is linked to the GitHub account behind it at sign-in.**
  It used to happen only while rendering the settings page, so a manager who set
  a project up entirely through their assistant and never opened the web app was
  never recognised later — and the gate on their own project turned them away
  when they signed in with Google. Only addresses GitHub has confirmed are
  linked.
- **A deployment says which code it is running.** `/oauth/status` and the MCP
  endpoint both report the commit, the branch and which tools hand back a link,
  read off the loaded modules rather than kept by hand. Settling whether a
  missing field was a bug in the code or a build older than the code took three
  rounds of reading source that was not necessarily the source running.

### Fixed
- **A spoofed `Host` header could choose the address in a link.** Two copies of
  the base-URL helper read `x-forwarded-host` and believed it. That was only ever
  a redirect away from whoever sent the header, until the view link started being
  built from it — a tool result now carries that address to an assistant, which
  presents it to somebody as a link to click. The request still names the
  address, so a preview deployment and a custom domain each link to themselves,
  but only a host the deployment already knows itself by from its environment is
  believed. See `src/base-url.js`.
- **Opening a project read an upstream error back to whoever typed the name.**
  Anyone signed in can put any `owner/repo` into the box on the projects page, so
  reflecting what GitHub said about it made the page a way to probe repositories
  and read the answers. A denial is still shown, because that one is written for
  the reader; anything else goes to the log.
- **Clearing your key left it running in the projects you shared it with.**
  Clearing removed the personal record and returned, so every project holding a
  copy went on calling the model with a key its owner had retired. Removing one
  from a project is still separate, because everybody there without a key of
  their own loses the model the moment it goes — but the projects are now named
  when you clear, instead of going unmentioned.

### Changed
- **A new project reviews every contribution, not only the destructive ones.**
  `init` used to record `additive`, which let a contribution that only adds
  become shared context immediately. The reasoning was that somebody adding what
  they know should not wait on an approval — but it picked the wrong axis.
  Whether a contribution can *lose* information is not the only thing worth a
  person's eye; whether anyone has read it is the other. Under `additive`, a
  member's assistant could add statements that every other member's assistant
  then reads as the team's own position, which is where a poisoned document or
  thread lands — the member never wrote those words, and nobody had to agree to
  them. New projects now queue everything, which is also what the product says of
  itself. **A project that recorded `additive` keeps it**: no migration, nothing
  rewritten, and a test holds that. `set_review_policy` now says what `additive`
  gives up, for a manager who wants it anyway. Closes #109.
- **Asking to skip review without being the manager no longer loses your
  words.** `apply: true` is the manager's alone, and it used to throw — before
  the contribution was logged, so a member whose assistant guessed wrong lost
  their text and had to write it again. The flag is dropped instead: the
  contribution is kept and takes the ordinary path, and the result carries
  `applyRefused: true` so the assistant says where it went rather than sending
  the same thing twice. Nothing is granted by asking. The one case for
  `apply: true` is a project's founding contribution (`totalWhys: 0`) — never
  bulk content like a long conversation or a document, which is the case review
  exists for.
- **The web pages carry one look, and it is the one people liked.** teamctx's
  own screens were system fonts on white; the tree view people asked for lives
  in a different app. The tokens, fonts and component styles from
  `git-for-non-tech-teams` are now teamctx's own, so the home page, sign-in,
  the project list, settings and the error page read as one product. Dark mode
  is new — the old app had none — and a switch in the corner of every page lets
  a reader override what their machine prefers. The page templates moved out of
  `api/oauth-server.js` into `src/views/`, which leaves that file with the
  routes it is named for; no page does anything it did not do before.

### Removed
- **The unused `@vercel/kv` dependency.** Nothing imported it:
  `src/oauth/kv.js` talks the Upstash Redis REST protocol over `fetch`, reading
  either the `KV_REST_API_*` or the `UPSTASH_REDIS_REST_*` pair, so the package
  was install weight that implied a storage backend teamctx does not use — and
  one Vercel has since retired in favour of Redis through its Marketplace.
  Existing deployments keep working unchanged; the env var names are untouched.
  A new check in `package.test.js` reads the import graph and fails on any
  dependency nothing imports, so the manifest cannot drift again. Closes #105.

### Documentation
- **"Borrow first" is now a step, not a hope.** About a quarter of teamctx's
  non-test code re-implements plumbing that maintained projects already provide
  — a connector per service, a hand-written ZIP and .docx reader, web sign-in
  and cookie sessions — and nothing in the process ever asked whether a library
  would do. The feature request template now has a
  **required** "Existing open source first" field, the PR checklist asks whether
  new plumbing uses a library or says why not, and `CONTRIBUTING.md` has a
  **Build vs borrow** section drawing the line: borrow connectors, file formats,
  auth and sessions, provider switching and Redis clients; build the context
  model, review and governance, scoping, compilation and provenance. Existing
  code is explicitly not to be rewritten for this — a swap happens when a piece
  breaks or needs extending. Closes #106.
- **Where a team layer would go is written down.** The intended hierarchy is
  team → project → workstream; today one team is one project.
  `docs/proposals/team-layer.md` records where that layer would slot in —
  inherited above the project the way a workstream inherits its project — why
  it is deferred (a project is one repository, and a team context would span
  several), and how it differs from cross-project links. The roadmap lists it
  under Later. Closes #84.
- **The roadmap no longer calls workstreams nestable.** Workstreams are peers
  that each inherit the project's context; nesting was never built, and
  `docs/workstreams.md` already says it is not supported.

### Added
- **A read-only view of where a project stands.** The only way to see the state
  of a project was to ask an assistant for it, which asks a non-technical manager
  to know what to ask. `/projects` lists the projects you are on, and
  `/project/<owner>/<repo>` answers the three questions people actually have: what
  the parts of the work are and who is on each, what is open and who has it, and
  what is waiting on the manager. Read-only — approving still happens where it
  already does. A member sees only the workstreams they are scoped to, and the
  review queue is shown to managers alone. A GitHub sign-in reads with its own
  token; a sign-in without one reads through the access the project lends, after
  the roster confirms the address.
- **The first contribution reads the project's context back.** A project's
  context usually starts as one long conversation pasted in at once, and what
  came back said only what changed — a summary line and a list of typed edits.
  The person who wrote it had no way to see what the context now *was*, at the
  one moment when correcting it is cheap. The founding contribution now carries
  a digest of the whole tree, trimmed to what can be read back in a few
  sentences: the connector is told to summarise it and ask what is missing, and
  the terminal prints it. Every contribution after it is unchanged.
- **The connector sign-in says who each way in is for.** Google and GitHub sat
  side by side under one question, with the difference between them in small
  print underneath, so the manager — who needs GitHub — had to read a footnote
  to find that out. Each choice now carries its own explanation, GitHub first,
  and the page names the project being connected to. Google is not offered at
  all on a project that lends no GitHub access, since that is the only way a
  member without a GitHub account reaches one; the page says so instead of
  sending them through a sign-in that ends in a refusal.
- **Unattended agents on the hosted connector.** A job that runs with nobody
  present — a nightly script, a scheduled agent — could only reach a project
  through a person's browser sign-in, acting as that person with every tool they
  had. A manager now issues an **agent token** on the settings page, per agent
  and per project. The agent is its own identity, recorded on the member list,
  and reads through the project's lent GitHub access. It runs on its own AI key
  if a manager gives it one — and on the primary manager's key if it has none,
  or if the provider rejects its own, which the settings page then flags. It sees and can call only `my_brief`, `contribute` and
  `task_done`; its contributions always wait for review whatever the review
  policy, it can close only its own tasks, and it sends at most 20 contributions
  a day. Only the token's hash is stored, and revoking it takes effect on the
  next request. See `docs/agents.md` and
  [docs/proposals/agent-tokens.md](docs/proposals/agent-tokens.md). Closes #92.
- **A project can be handed over, or managed by more than one person.** The
  manager was whoever ran `init`, and nothing could change it: a builder could
  not hand a project to a client, and nobody could cover for a manager on leave.
  A project now has a **primary manager** and any number of **co-managers**, who
  approve exactly as the primary does. `teamctx manager list | add | remove |
  transfer`, and the `manager_list`, `manager_add`, `manager_remove` and
  `manager_transfer` tools. Only a current manager can change the managers, only
  the primary can hand the primary role over, the primary cannot simply be
  removed, and a project is never left with none. Managers are identified by
  email address, the one form a clone, a GitHub sign-in and a Google sign-in all
  recognise. Existing projects need nothing: their manager is already the
  primary. Closes #86.
- **The project runs on its primary manager's key, and a new manager brings
  their own.** Before anyone is made primary manager, they must have added a
  working key to the project themselves; it is checked with the provider's
  list-models endpoint, which spends nothing, and the result is recorded in the
  commit. A co-manager needs no key. If the project lends GitHub access, the new
  primary must also be the one lending it, so members who signed in with Google
  never depend on somebody who is no longer in charge. A
  request with no key of its own runs on the primary manager's project key, so
  handing a project over changes whose key it runs on without moving a secret
  between people. Nobody can step out while members still reach the project
  through GitHub access they lent. The primary manager can still remove the key
  the project runs on, since it is theirs, but is warned first that everyone
  without a key of their own loses the model. On a deployed project, manager changes are made through the
  connector, where these checks can run; from a clone they are refused with that
  instruction. Because the terminal tells a deployed project by its `deployUrl`,
  only a manager can change that value, and once recorded it cannot be cleared.
- **A manager who is not a repository admin can lend GitHub access.** Lending
  matched the signed-in person against the managers by GitHub id alone, and
  managers are identified by email, so only repository admins got through.
- **Sign in to the settings page with Google.** It offered only GitHub, so
  somebody added to a project by email could not save a key at all. Anyone on a
  project — a manager, a roster member, or somebody with push access — can now
  add a key to it, and a project holds one key per person instead of a single
  slot the first sharer owned. Lending GitHub access and creating a project still
  need a GitHub sign-in.
- **A recipe for building a project for a client, then handing it over.**
  `recipes/hand-off-to-a-client.md` walks a builder through seeding a project
  from the documents a client signed off on, adding the reasoning behind them,
  and bringing in the client's people — then either staying on as manager or
  handing over, repository and all. It tells the client what to expect,
  including the one GitHub account a handover needs. Closes #87.

### Changed
- **Signing in works the same way wherever you are asked to.** "Sign in" led
  straight into GitHub from the home page, the nav bar, the new-project page and
  the project pages — so somebody invited to a project by email was thrown at an
  account they do not have, with nothing on screen to say another way in existed.
  Settings and the connector each drew their own sign-in screen with their own
  rule. There is one screen now, at `/signin`, and every door leads to it
  carrying where you were going. Google is offered unless the deployment has no
  Google client, the step needs a GitHub account of its own, or the project has
  lent no GitHub access; when it cannot be used it stays on the page, greyed out,
  with the reason under it rather than simply missing.
- **AI keys on the hosted server are stored by verified email.** They were
  stored by GitHub id, so a person who saved a key signed in with GitHub could
  not find it signed in with Google. Keys saved under a GitHub id are still read,
  so nothing saved before this change stops working.

### Added
- **Nobody is brought onto a project with nothing in it.** A manager could
  invite somebody the moment a project existed; that person connected, their
  assistant pulled their brief, and the brief said "No context yet" — the worst
  first impression the product can make, and one sentence of work away from not
  happening. `member add` and `member scope` now refuse while the project has
  no context, and while any workstream the person is being put on has none of
  its own, since a member reads both. A project-wide member is checked against
  the project alone. The refusal says what to add in the manager's own words
  and names the person waiting, so the assistant can fix it in the same breath.
  It runs before the GitHub invite, because inviting somebody and then refusing
  to add them is worse than either outcome. Enforced on every path the product
  offers; somebody holding a clone can still write a roster entry by hand, and
  this says so rather than implying a wall that is not there. Closes #82.
- **`member_add` can scope somebody as they join.** Its handler always passed
  `workstreams` through, but the tool never declared the argument, so no client
  could send one — scoping meant adding the person project-wide first and
  narrowing them afterwards. `member_scope` is in the tool reference now too.
- **One thing a member reads before they start.** `teamctx brief`, and the
  `my_brief` tool. Somebody joins a project, asks their assistant what they
  should be doing, and the best answer available was a bare list of task titles
  — so the assistant started contributing to a project it had never read. The
  brief answers in one read: their open tasks grouped by where the work sits,
  the compiled context for the part of the project they are on (the project's
  own goals with their workstream's beneath them), their role if they have one,
  and a line saying where they are and to read it before picking anything up.
  It knows who is calling, so nobody is asked their own name. A scoped member
  gets their thread and the project above it, never a sibling — including the
  tasks and roles they hold at project level, which a scope hides no more than
  it hides the context above them. A role is named as theirs only when it
  carries their address; one that merely sits on their thread is shown as
  what it is. It spends no AI
  call, deliberately: a member's assistant opens this first, every time. It is
  now the first step in the member sequence the agent guidance describes, ahead
  of contributing or marking anything done. Its description answers in the words
  people actually use — "what should I work on", "what are my tasks", "where am
  I" — because a client that searches for those and finds only `list_tasks` has
  a tool it cannot reach; `list_tasks` no longer claims that trigger for itself
  and points here instead. Closes #83.

### Fixed
- **Test files no longer count as serverless functions.** Vercel deploys every
  `.js` file under `api/` as its own function, test files included, which put a
  deployment at the Hobby plan's limit of 12 with only 5 real handlers. A
  `.vercelignore` now leaves `api/**/*.test.js` out of the deployment.
- **The roster records who added a member by email, not GitHub id.** A member
  added by somebody signed in with GitHub was recorded as added by
  `github:<id>` — meaningless to anyone reading the roster, and not the form
  managers are identified by. It is now their verified address, `git:<email>`,
  whichever way they signed in; the GitHub id is kept only when a sign-in carried
  no address. Existing entries are left as they were written.
- **A member who signs in with GitHub is called what the manager named them.**
  They were named after their GitHub login instead, even when their verified
  address matched their roster entry. Tasks assigned to their roster name never
  reached them, their work was credited to the login, and an assistant — left to
  guess who that login was — could take it for someone else's name in the
  project. A Google sign-in was already named from the roster; a GitHub sign-in
  now is too, matched by address or login, and a name they set for themselves
  still wins. `my_brief` also states who the caller is.
- **Adding someone to a project handed over nothing.** `member_add` wrote the
  roster entry and reported success; the link that person needs to reach the
  project took a second call, and on a real project that call was never made —
  two people were added, both told they were in, and neither was sent anything.
  It now returns `connectUrl` with the member, and `get_connect_url` shares the
  same resolution so the two cannot disagree about the URL.
  The link was also failing for a second reason: it was built only from a
  recorded `deployUrl`, and no project created through the web flow has one —
  so every one of them refused to hand out its own connector. A hosted request
  arrives at the address it would name, so the server now falls back to that
  host when nothing is recorded. `deployUrl` remains an override, and remains a
  genuine prerequisite on a clone, which has no request to read.
  And nothing tells a caller there is no link any more. Whoever is asking
  reached the project through a connector, so a link demonstrably exists; when
  the server cannot build one it says to hand over the address of the connector
  already in use rather than sending the manager off to configure something
  before they can invite anyone.

- **Snapshots handed a scoped member every tree.** `list_snapshots` returns
  whole snapshots, trees included, and `snapshot_create` — which is not
  manager-gated — returns the one it just built over every workstream. Both were
  a wider door than `get_snapshot`, which had already been closed. All three
  filter through one place now.
- **`ask` read a role file the caller could not open.** `get_role_context`
  refuses a role bound to a workstream outside the scope; passing the same role
  to `ask` fed its compiled context into the answer instead.
- **Splitting used a stored preference instead of the caller's scope.** A member
  whose saved workstream had since been taken off their scope got that tree back
  from `suggest_workstream_splits`, and could rewrite it with `workstream_split`.
  Both now resolve the target the way every other tool does.
- **Splitting the project left every sibling showing what it had lost.** Whys
  that move out of the project stop being inherited, but the compiled pages that
  showed them were never rewritten.
- **The migration left survivors with no inherited section**, and could leave
  `project.md` disagreeing with `project.json` — the page was kept whenever one
  existed while `main`'s Whys were merged into the tree underneath it. The page
  is compiled from the tree now rather than copied, so the two cannot drift, and
  every surviving workstream is recompiled once `main` is gone.
- **The terminal's contribute prompt regressed in a merge.** It went back to
  asking "submit for manager approval?" for contributions the policy applies
  immediately. Restored, and now covered by a test so it cannot revert quietly.

### Fixed
- **A change to the project never reached pages that were already compiled.**
  Inheritance is concatenation at compile time, but a compiled page is written
  once and does not re-read anything — so a contribution at project level landed
  correctly and every workstream's page went on showing the project as it was
  before, which is the version a member actually reads. A project-level
  contribution, reflection or approval now rewrites every workstream's page.
  Role files are not in that pass, because each one is an AI call and a project
  with eight roles would spend eight of them on every sentence the manager adds;
  a role file catches up when its own workstream is next written to.
- **Splitting a workstream stripped the inherited section from its own page.**
  The source's page was rewritten without the project above it, and stayed that
  way until something else happened to touch it.
- **A snapshot handed a scoped member every tree anyway.** The filter applied to
  one of the two places the workstreams appear in the response, and they were
  the same array.
- **`get_status` listed every role and the workstream behind it**, including the
  workstreams the same response hides from a scoped member.
- **`get_stats` threw on any migrated project when asked about `main`.** The
  name resolves to project level, which is `null`, and the fallback handed the
  raw `main` to a function that no longer knows any such workstream. Statistics
  also stop filing project-level activity under `main`; the project is its own
  row, listed first.
- **Tools reported work landing on `workstream "null"`.** At project level there
  is no id, and the client is told to read these strings back word for word —
  so on an unsplit project, which is most of them, `contribute`, `reflect`,
  `role_add`, `role_assign`, `review_approve`, `task_rm` and `workstream_use`
  all named a workstream called null. The terminal's `task add` printed the same
  thing, and a compiled task prompt told the agent it belonged to `main`.
- **An explicit request for project level was read as "wherever you are".**
  `task_add` resolves `main` to `null` before calling the core, and the core
  treated that `null` as "nobody said", creating the task in the caller's active
  workstream instead of on the project.
- **The terminal offered a contribution to a manager who was never going to see
  it.** It asked "submit for manager approval?" before working out whether the
  policy required review; under the default `additive` policy an add-only
  contribution is written straight to shared context.
- **Two config commits were attributed to `[object Object]`.**

### Fixed
- **The migration never ran on a hosted project.** `migrateIfNeeded` opened by
  joining a filesystem path, and hosted has no filesystem — `teamctxDir` there
  is the repository the session is scoped to, not a path — so the first line
  threw on every hosted call and the caller's best-effort catch made it look
  like a project that needed nothing. Every hosted project was left on the old
  shape while the code read as though it had been converted. It now takes the
  session path, where the only migration a hosted project can need is the
  project layer: `init` has written both flags since hosted projects were first
  creatable, so nothing hosted predates workstreams. Covered by a hosted-session
  test, since every other migration test runs against a real filesystem.

### Fixed
- **A task on the project compiled its context twice.** `task compile` passed
  the project tree as the inherited half of a tree that already was the project,
  so the prompt carried every Why, What and How twice — the second copy under an
  "inherited from the project, read-only here" heading that means nothing on the
  thing it came from. This was the default case, since the migration folds every
  task on a project that never split to project level, and the compiled prompt
  is what a person actually acts on.
- **Approving a project-level contribution rendered the project twice.** The
  approve path passed the project as the inherited half of a tree that already
  was the project, so `project.md` and any project-level role file came out with
  every node duplicated under a heading saying it came from elsewhere. Same
  shape as the task-prompt bug, on the other write path; every place that
  compiles a tree now resolves the inherited half the same way.
- **A member's workstream scope had a set of doors left open.** It was enforced
  on the workstream and context tools, but a scoped member could still name a
  task id and get a sibling workstream's task back — including its compiled
  prompt, which carries that workstream's whole tree. `get_task`,
  `task_compile`, `task_add`, `task_assign`, `task_done`, `task_reopen` and
  `task_rm` now check the workstream the task lives in, and `reflect`,
  `suggest_roles` and `get_stats` check the workstream they are handed, which
  closes a path to rewriting a tree the caller could not read. `list_roles` and
  `get_snapshot` are filtered rather than refused, since both are listings, and
  so is `list_pending_reviews`, which had been showing a scoped member the
  summary and operations of a contribution queued against a workstream they
  cannot read. `role_add` and `role_assign` check the workstream they are handed,
  since a role is a compiled view of one. A refusal reads exactly as an unknown
  workstream does, so probing learns nothing.

### Fixed
- **The first role on a new project was refused.** `role_add` checked its target
  against the workstream list, and the project is not in that list and never will
  be — so on a project that had not split, which is every project on the day it
  is created, creating a role failed as an unknown workstream. Roles now sit at
  project level properly: created there, recorded as project level rather than
  as a workstream called `main`, and movable back there from a workstream.
  `suggest_roles` reads the project tree for the same reason — it had been
  suggesting roles for a project it could not see. A role on a workstream is
  compiled with the project above it, the way every other view of that
  workstream already was. `teamctx role add` in the terminal refused the same
  case for the same reason, and no longer does.
- **`get_config` reported `main` as the project's default workstream.** There is
  no such workstream any more; the default is the project itself.
- **The migration deleted every task that was sitting on `main`.** Tasks live
  inside the tree file, and folding `main` into the project carried its Whys but
  wrote nothing else before deleting it — so on a project that had never split,
  which is most of them, every open task disappeared at the moment of upgrade.
  They are carried across now, merged by id the way the Whys are, and they keep
  the workstream they were recorded with, which already reads as project level.
- **The project itself was outside every scoped member's reach.** A scope names
  the workstreams a member may read, and the project tree is not one of them —
  it is the base their own workstream inherits, so a member refused it was
  reading half of their own context. Scoping now starts below the project: its
  tree, a role that sits at it, and a task recorded on it are readable by
  everyone on the roster, while a sibling workstream stays refused in the same
  words as before. Where a scoped member *lands* is unchanged — their own
  workstream, not the project.
- **A task could be reported as project-level when it was not.** A task carries
  the workstream it belongs to, but an older one may not, and the fallback read
  the task's own empty field as "the project" before falling back to the tree it
  came from. For a scoped member that put a sibling's task in their list.
- **`ask` could not see the project's own context.** It read the caller's
  target as a workstream, and at project level — where everyone stands unless
  they choose otherwise — that found nothing, so a project full of context
  answered "there is no Why/What/How here yet". All three surfaces read the
  right tree now: the terminal, the `ask` tool, and the hosted ask page, which
  had been reading a compatibility shim pointing at `main`. A question asked
  inside a workstream is answered with the project above it, the same
  inheritance every other compiled view already had. A role that sits at
  project level is followed there rather than losing to whichever workstream
  the caller happened to be in.
- **Splitting the project could not be accepted.** The proposal read the
  project tree, but accepting it still read and wrote through
  `readWorkstream` — at project level that is a workstream whose id is the
  string "null", so a valid proposal died on "has fewer than 2 Why nodes". The
  first split of a new project is now the ordinary path it was meant to be: the
  source is read and written as the project, its compiled page is `project.md`,
  and the workstream that comes out of it is born with the project above it —
  the project as it stands once those Whys have moved out, so nothing is both
  inherited and owned.
- **Asking who the manager is answered "nobody" for projects that had one.**
  `get_status` and `get_config` both read `config.manager`, the legacy
  display-name field, which is empty on every project created since the gate
  moved to `managerKey` — so an assistant asked "who can approve here?" reported
  `manager: null` while the gate was set and working. Both now report the gate,
  with the display name kept as `managerDisplayName`. They are fixed and tested
  together, because fixing one and not the other is how this survived being
  found twice.
- **A broken manager gate now says so.** The refusal named the caller and
  refused them in the same sentence — "only the configured manager
  (name:Ada Lovelace) may approve or reject. You are Ada Lovelace
  (github:123818561)" — which reads as a contradiction rather than a problem
  with the project. It now says the gate is a display name, that nobody can
  match one, and what to run. `teamctx config manager` says it unprompted too,
  since every approval on such a project is already failing.
- **A project created on the web was born with a gate its own creator could not
  pass.** `init` ran inside a session but with no ambient actor, so the caller
  resolved from `config.me` to `name:<display name>` — a key nobody can present
  again, since the hosted server knows people as `github:<id>` and a Google
  sign-in as `git:<email>`. Manager-gated commands were refused to the person
  who created the project. The web flow now passes the identity explicitly, as
  `git:<email>` so the same person is recognised whether they return through
  GitHub or Google, and `init` refuses a display-name identity outright rather
  than writing a gate that cannot be matched.
- **`get_config` answered "no manager" for a project that had one.** `manager`
  is the legacy display-name field and is usually empty; the identity lives in
  `managerKey`. It now answers the question that was asked, with the display
  name still available as `managerDisplayName`.
- **`/oauth/status` says whether Google sign-in is configured.** Without
  `GOOGLE_OAUTH_CLIENT_ID` the `/authorize` step skips the account chooser and
  goes straight to GitHub — correct, but silent, so it reads as the chooser
  being broken rather than switched off. Nothing reported it either way.
- **Naming a project something that already exists dead-ended on GitHub's API
  wording.** The manager asked for a project name, not a repository, and "name
  already exists on this account" is not something they can act on — yet it is
  the most reachable failure in new-project onboarding, because retrying the
  same name after any error is what people do. The page now says which account
  already has that project, and offers a name that is free for them to click.
  Nothing is suggested unless GitHub actually confirmed it is available: a rate
  limit is not a free name, and offering one would send the manager back into
  the same failure. Being unable to create in an organisation says that, and
  says to pick a personal account or ask an owner. Closes #58.
- **The settings page read as one long document.** Three sections, each a
  top-level heading separated by a horizontal rule, in a column narrow enough
  that they could only stack — and the first had no heading at all, so it looked
  like a continuation of the header. "Create a new project" sat above the
  settings, ahead of whatever you actually came to change. It is now one page
  heading with three cards that lay out side by side when there is room, the
  new-project link has moved into the header where the other navigation is, and
  there is a way back to the home page. The GitHub login in the header is
  escaped, which it was not.
  Four things found by looking at it: the project dropdown rendered its list
  white-on-white, because a transparent select opts out of the colour scheme and
  the popup is painted by the OS — the options were there, invisible, findable
  only by the scrollbar beside them. Three cards of different heights in a
  two-column grid left a hole under the short one, so they pack in columns now.
  The header spread its links across the full width. And the whole thing was
  black and white, with no focus ring on any control.
  The project field also lets you type to narrow it. A `select` only jumps to
  the first letter, so finding one repository among dozens meant scrolling —
  and it could not accept a name the capped listing had missed. Each picker
  gets its own list, since two sharing an id leaves the second empty. In the
  header, a link that goes somewhere, an action that makes something and the
  account you are signed in as no longer look identical, and the account sits at
  the edge of the column rather than in the middle of the actions.
  The home page's call to action was a `<button>` inside an `<a>`, which is
  invalid and renders as one stretched control with whatever follows jammed
  against it. Both are styled links now.
  All of which the pages now share: one navigation bar — Home, Settings, New
  project — on every page, marking the one you are looking at. Each page carried
  its own header before, so the links differed by page and none of them said
  where you were. Signed out it offers only what is reachable: Settings and New
  project both bounce to sign-in, and showing them is a dead end dressed as a
  choice. The sign-in, error, project-created and retry pages carry it too —
  each was a dead end with no way back to the page explaining what you were
  signing into. Part of #66.
- **The recipe guide asserted what a client can and cannot do.** "ChatGPT can't
  run `teamctx` for you" was scoped to the recipes, which are copy-paste by
  nature, but read as a blanket claim, and was never revisited when the hosted
  MCP server landed. The loop is agent-agnostic — nothing in it is specific to
  one client — so the page now describes what the recipe flow is, points at the
  connector as the route that needs no terminal, and leaves what a client
  supports to that client. Part of #46.
- **A team member could make themselves the manager.** `config_set` accepted
  `manager` and `managerKey`, and nothing checked who was asking — so someone
  invited with deliberately reduced, roster-gated access could grant themselves
  approval rights and then sign off their own submissions, which is the whole
  trust boundary the invite exists to draw. The gate is now pinned at `init` to
  whoever sets the project up and is not writable afterwards: both keys are off
  `config_set`'s writable surface and `teamctx config manager` is gone, so there
  is no reachable path rather than a gated one. `init` pins to the caller's
  identity rather than the name they type, since a display name is settable by
  its owner. A project with no manager recorded still accepts the first one,
  which is how an existing project adopts the gate.
- **One person is now recognised on every surface they connect from.** An actor
  key depended on how you arrived — `git:<email>` from a clone, `github:<id>`
  from the hosted server — so a manager gate pinned from a laptop refused the
  same person in a chat client, and would have refused them again signing in
  with Google. An email address is the one identity all three can agree on, so
  teamctx now asks GitHub for `user:email`, reads the account's *verified*
  primary address (an unverified one would let somebody claim a gate pinned to
  an address they do not own), and matches a `git:<email>` gate against it.
  A Google sign-in resolves into that same namespace, and the manager no longer
  needs a roster entry to use it — they were being turned away from their own
  project for signing in the way they tell everyone else to.
  **Existing hosted sessions must authorise once more** to pick up the new
  scope; until then they are matched by numeric id, which still works.
  `teamctx config manager --add <ref>` adds an identity other than the one in
  use, for a gate that predates this.
- **The manager could be locked out of their own project.** An actor key
  depends on how you connected — a clone resolves you from `git config` as
  `git:<email>`, the hosted server resolves you from GitHub OAuth as
  `github:<id>` — and the gate compared one stored key exactly. So pinning the
  gate from a laptop and then reaching the project from a chat client refused
  you your own project, which is now the ordinary way to work. The gate reads
  `managerKeys` as well as `managerKey`, and `teamctx config manager --add-me`
  adds the identity you are using now. `teamctx config manager` with no
  arguments says when the gate does not recognise you, instead of leaving it to
  be discovered at the moment of approving something.
- **Lending a project GitHub access asked for the wrong thing.** It required
  repository admin, a permission bit standing in for the question actually
  being asked, and every failure to answer it — including a session with no
  token, and a rate limit — reported "you need admin access", told to people who
  had it. Admin or being the project manager now qualifies, matched against
  every identity the gate knows, and each failure says what actually happened.
- **`init` over the hosted MCP server crashed instead of bootstrapping a
  project.** `initProject` was the one write path with no hosted branch: it ran
  `join(projectDir, '.teamctx')` first, and in hosted mode `projectDir` is the
  `{__backend:'github'}` context object, so it threw `The "path" argument must
  be of type string` before touching anything. It now branches on
  `getCurrentSession()` the way every other write path already does, writing
  through the GitHub adapter rather than `mkdirSync`/`writeFileSync`. You could
  not start a new project through the hosted surface at all before this.
  Fixes #32.
- Ten mutating MCP handlers passed `projectDir: projectRoot` rather than the
  hosted-safe `gitCwd`. Harmless in practice — everything they reach checks for
  an ambient session before using `cwd` — but that guard was the only thing
  keeping the context object away from git, which is the wrong place to rely on.
- The init commit made over MCP now reads `chore: initialize teamctx for "…"
  (via mcp)`, matching the `(via mcp)` note `contribute` already appends. A repo
  bootstrapped from a chat client has no local checkout and no shell, so the
  history was the only record of where the commit came from — and it did not say.

### Changed
- **`reflect` is no longer available to every member.** It replaces the whole
  shared context with whatever the model returns — no diff, no confirmation, no
  queue — and had no manager gate at all, so any member from any client could
  trigger an unreviewed full rewrite. It now follows the project's review
  policy: manager-only under `all` and `additive`, and open to anyone under
  `none`, which is what it did before. This is the one behaviour change on
  upgrade for an existing project; choosing `none` restores it.

### Added
- **The AI proposes how a project is organised, in one pass.** Which parts of
  the project tree become workstreams, and — per workstream — how a person's
  part in it is best expressed: as the tasks assigned to them, as a named role,
  or as owning the whole thread. Those were two questions before, answered by
  two tools, leaving a manager to reconcile two disconnected lists themselves.
  The membership model is proposed rather than fixed by the product, because one
  manager runs a project as a task list where somebody's role *is* what is
  assigned to them, and another gives a person a workstream to own. Choosing one
  for everybody would be the product overruling the person running the team.
  `teamctx workstream propose` and the `propose_structure` tool. It writes
  nothing — `workstream split` is still what creates a workstream — and on a
  project with no context yet it says so in plain words rather than guessing.
  A model the AI invents falls back to the narrowest of the three, which claims
  the least about how somebody works.
  Roles come back in the same call rather than through `suggest_roles` — one
  round trip, and the roles are proposed against the workstream they would
  belong to rather than against one that does not exist yet. Nothing creates
  them; `role_add` still does, once the workstream it binds to is real.

- **Project context is its own layer, and workstreams inherit it.** A workstream
  used to be a standalone tree, and `workstream split` *moved* Whys out of
  `main` — they partitioned, and nothing was shared. So a member scoped to one
  workstream got a complete tree and an incoherent brief: the constraints every
  node in it depended on lived in a sibling tree they could not see.
  There is now a project Why/What/How tree in `.teamctx/project.json`, governed
  by the same contribution → approval pipeline, and every compile path renders
  it above the workstream's own, marked read-only. Inheritance is concatenation
  at compile time — a workstream's stored JSON never holds project nodes, so
  editing project context changes every compiled view without rewriting a
  single workstream file.
  `contribute`, `ask`, `reflect`, `get_workstream` and `workstream use` all take
  the project as a target: naming no workstream means the project, and
  `workstream use` with no id goes back to it, so picking a workstream is not a
  one-way door out of the whole picture. A scoped member (#77) always sees the
  project tree — it is the read-only background that makes their own branch
  legible.

### Changed
- **`main` no longer exists.** It was created at `init` and did two jobs at
  once: a workstream, and wherever "the project" had to live because nothing
  else could. New projects start with a project tree and no workstreams;
  existing ones are migrated on the next command, in either mode — the older
  workstreams migration only ever ran on a clone, so hosted projects would
  have sat unmigrated indefinitely.
  The migration folds `main` into the project tree, drops it from
  `workstreams[]`, rebinds `main`-bound roles to project level and unsets
  `activeWorkstream`. A project whose only workstream was `main` ends up with
  compiled output that is byte-for-byte what it was. `--workstream main` and a
  stored `activeWorkstream: "main"` keep resolving, to project level.

### Fixed
- **The terminal ran a second copy of `contribute` and `reflect`.** Both CLI
  commands were reimplementations rather than wrappers, and the copies had
  drifted in both directions: `teamctx contribute` never learned about the
  review policy, and only the terminal's `reflect` preserved provenance — so a
  rewrite over MCP dropped every statement's source trail. Both now run the
  same code the MCP server does. One behaviour changes with it: `teamctx
  reflect` from a clone is manager-gated under the `additive` and `all` review
  policies, where it used to run for anybody. That is the gate the tool already
  applied, and a rewrite of a whole tree is the last thing that should have
  been the exception to it.
- **Approving a project-level contribution would have lost it.** The approve
  path defaulted a missing workstream to `main`, so a contribution with no
  workstream would have been written to a file that no longer exists — after
  review, which is the worst place to lose one. `status` and `snapshot` had the
  same fallback without the data loss.

- **A member can be put on named workstreams instead of the whole project.**
  `workstreams` on the roster entry, set with `teamctx member add <ref>
  --workstream <id>` or the `workstreams` parameter on `member_add`, and
  changed later with `teamctx member scope`. Both are manager-gated: scope
  decides what someone may read, so a member able to widen their own is not
  scoped at all. A member with no list is project-wide, which is every member
  that exists today — nothing changes on upgrade.
  Enforced at the server for anyone who signs in with Google. Since #50 they
  have no repository access of their own and every read runs on the project's
  lent credential, so the server is their only path and the scope is a boundary
  rather than a label: `get_context`, `list_workstreams`, `get_workstream`,
  `get_role_context`, `ask`, `list_tasks`, `contribute` and `workstream_use`
  all honour it, and a workstream outside the scope is refused with the words
  an unknown one gets, since "you may not read X" teaches that X exists.
  `ask` and `list_tasks` take a workstream argument so an agent can narrow when
  the user names one — but the server clamps either way, so leaving it out
  cannot widen anything and the boundary never depends on the agent choosing
  well.
  It stays advisory for a GitHub collaborator, who holds a clone and reads
  every workstream in it. The CLI output and the `member_add` tool description
  say which of the two a person is, rather than implying a wall that is not
  there.

- **`teamctx config manager --repair`**, for projects created on the web before
  #71 pinned their manager gate to `name:<display name>` — a value nobody can
  match, so the creator was locked out of their own project with no way back
  short of knowing to hand-edit `.teamctx/config.json`. Two of the three real
  projects from onboarding testing carried one.
  It re-pins the gate to the caller's own identity, and refuses unless two things
  hold: the gate is a display name, and the caller is the project's creator. The
  second matters because "the gate is already open" justifies passing it, not
  taking it — repair turns "anyone may approve" into "only this person may", so
  unguarded the first to run it takes the project and locks out the one it was
  for. The creator is read from the repository rather than the config: the
  author of the commit that added `.teamctx/config.json` ran `init`, and
  history cannot be rewritten without the push access repair already needs. A
  display name is the fallback when that history cannot be read.
  Available from a chat client as well as the CLI, which is where it matters
  most — there is no clone there to fall back on and no file to edit by hand.
  Hosted callers read the creator from the commits API rather than `git log`.
  A token that cannot reveal its owner's email is treated as *unknown* rather
  than as a mismatch, since calling it one would refuse the creator on the one
  surface where they have no other way in.
  The repaired gate is pinned to the caller's **email**, not to whatever key
  their surface happens to use — a hosted GitHub caller resolves to
  `github:<id>`, and pinning that would rebuild the single-surface gate #71
  existed to remove, locking the same person out the moment they signed in with
  Google. Where only an id could be pinned, it says so rather than leaving a
  half-fix looking like a whole one. That refusal is the whole safety argument: against
  a working gate this would be the privilege escalation #49 removed. It is safe
  because a `name:` gate is *already* open — the value comes from `config.me`,
  which is committed and shared, so anyone with the repository and no local git
  identity already presents that key and passes. Repair does not open a door;
  the door is open, and repair closes it.
  Over a connector the bar is narrower than on a clone, because a member there
  acts on the project's *lent* credential — which has push access while the
  member is emphatically not the manager, so "can push" proves nothing. There
  the caller is admitted on the repository's history or not at all, and the
  display-name fallback is unavailable: the gate's name is public through
  `get_config` and anyone can set their own to match, so on the one surface
  with no file to hand-edit it would be the entire check. A lookup that fails
  refuses that attempt and says to try again, rather than falling through to
  something weaker or stranding the manager it exists for.
  A gate left on the older `manager` display-name field is repairable the same
  way, since that is the same problem by a different route and `assertManager`
  already pointed people at repair for it. And `get_status` and `get_config`
  now report `managerGateBroken`, so the state is visible while orienting
  rather than only at the moment an approval is refused.
  Closes #73.
- **The manager chooses how much of a contribution needs their approval.**
  Review was all-or-nothing and unsettable: every contribution queued, so on a
  small project one person approved every note anyone wrote before anyone else
  could see it. A project-level `reviewPolicy` now offers `all` (queue
  everything, the previous behaviour), `additive` (contributions that only add
  land immediately; anything that edits or deletes an existing statement still
  waits) and `none` (everything lands). The axis is what a contribution can
  destroy rather than who sent it — a contribution is not an append, and the
  distiller does return operations that delete statements other people wrote.
  Set it with `teamctx config review-policy <value>` or the `set_review_policy`
  tool. Like `managerKey`, it is deliberately off the `config_set` surface and
  gated on the caller: anyone able to set it to `none` could then write
  anything. A project with no policy recorded reads as `all`, so upgrading
  changes nothing; new projects start `additive`.

- **A project no longer starts out knowing nothing.** A workstream is created
  with no whys and nothing pushed it out of that state, so the rendered context
  read "No context yet" until somebody contributed — a manager finished setup,
  connected, and found a project that knew nothing about their work. The
  guidance now names the founding contribution: when `get_status` reports
  `totalWhys: 0`, the agent calls `contribute` with `apply: true` so the opening
  message lands rather than queueing for the manager to approve their own words,
  with nothing yet to review it against. Every later contribution still queues.
  The condition rather than "just after `init`", so it covers a manager seeding
  a project in the turn they made it and one returning to a project left empty.
  No new tool and no schema change: `contribute` already took `apply: true`,
  already gated it to the manager, and already distils free text into the tree.
  `contribute`'s own description carries a short version, because this trigger
  is a condition rather than a tool and so has no natural fallback in a client
  that ignores the server's instructions. Closes #70.
- **The MCP server now tells a connected agent when to reach for what.** It
  shipped 41 tools and an empty `instructions` field — the one place MCP gives a
  server to speak to the model before any tool call. A host had the whole
  surface and no way to sequence it, so walking a manager through setup it did
  what an agent does when it cannot tell what to do next: explained teamctx's
  data model — workstream, why-tree, compile — to somebody who had never asked
  to learn it. The server now sends the two sequences that actually occur (a
  manager setting a project up, somebody picking work up) and the rules that
  stop the common wrong turns: act rather than explain, keep the internal
  vocabulary out of the conversation, and say a contribution was *sent for
  review* rather than added. The tool descriptions carry the same guidance
  per-tool, because whether a host surfaces `instructions` to its model is that
  host's business and varies. Closes #59.
- **Pick a project instead of spelling one, and share the key you already
  saved.** The share and lend forms asked for `owner/repo` as free text, so
  setting either meant remembering the exact spelling of a repository you had
  already chosen once — and a typo stored a setting against a project that does
  not exist, which fails silently later rather than at the point of the mistake.
  Both now offer the repositories your token can push to, read-only ones left
  out because offering a choice that gets refused a click later reads as a bug.
  Sharing also gained "share the key I already saved": a provider shows an API
  key once, so asking for it a second time assumes you kept it. The two forms
  stay separate on purpose — a personal key and a project key are how you tell
  your own spend from the team's. Part of #66.
- **Start from a repository you already have.** New-project onboarding could
  only create one, so somebody who already had a repo was made to make a second.
  It is the same path a failed-init retry already used — skip creation, run
  `init` — so picking one from the list is all that was missing. A repo that is
  already a teamctx project says so and names which, rather than reporting the
  failure from inside `init`.
- **The project-created page continues the flow instead of ending it.** It gave
  the connector URL and stopped, which read as finished. It now says what to do
  in that chat — describe the project, turn it into tasks, invite whoever is
  doing it, review what comes back — and that the last pair is the loop rather
  than the end of setup. Part of #66.
- **A front door.** It describes the whole tree — why a team decided something,
  what that requires, how it gets done — and the per-role slice, rather than
  only the top level. There was no `/` route at all — every path started at
  `/settings`, which assumes you already know what teamctx is and that you have
  a repository, so a manager sent the deployment URL had nowhere to arrive. The
  landing page says what teamctx is, lays out the five steps in order rather
  than revealing them one click at a time, and makes clear the work does not
  stop at setup: teams keep pulling context and sending work back, and the
  manager keeps reviewing. Signed in, the button continues where they left off.
  `vercel.json` routes `/` to the server, without which the route would have
  404'd in production while working locally.
  Signed in, it stops being an explainer and becomes a hallway: it lists the
  projects you have configured, deduplicated across the ones you share a key
  with and the ones you lend access to, and links to settings plainly rather
  than behind a vague "continue". One account can hold many projects — the
  per-project settings live as rows on the one settings page, so every project
  links to the same place. Part of #66.
- **"What are my tasks?"** — `list_tasks` and `teamctx task list` take `mine`
  / `--mine`. The task loop shipped in #47 worked from the second step onward;
  the first one needed the caller to already know the exact display name this
  project has for them, which an assistant can only guess at. Tasks now record
  an `ownerKey` when raised for the caller, so `mine` matches on identity as
  well as name: a display name changes with `teamctx config name` and differs
  between a clone and a chat client, either of which would quietly stop a
  member's own work being theirs. Existing tasks carry no key and still match by
  name. `mine` with `owner` is an error rather than an intersection. Part of #46.
- **Team members no longer need a GitHub account.** GitHub is where a teamctx
  project is stored, not who the people on it are, but joining one meant opening
  a GitHub account, being added as a collaborator, and authorising GitHub OAuth
  — which for a non-technical member was the whole onboarding blocker.
  A member invited by email can now sign in with Google. teamctx does not verify
  addresses itself: it reads `email_verified` from Google and refuses anything
  else, because a Google account can be created against an address its holder
  does not control. The verified address must then match a roster entry, or any
  Google account would be a member of every project.
  Such a member has no GitHub token, so the project lends one: the manager
  stores a credential from `/settings`, pinned to a single repository and usable
  only by people the roster names. Commits are attributed to the member, and
  their contributions still queue for the manager's review — `assertManager`
  compares the resolved actor against `managerKey`, which a member never is.
  Both halves are optional. Without `GOOGLE_OAUTH_CLIENT_ID` the sign-in flow
  goes straight to GitHub exactly as before. See `docs/mcp-hosted-setup.md`.
- **Project members.** `teamctx member add <username|email>`, `member list`,
  `member rm`, plus `list_members`, `member_add` and `member_rm` over MCP. A
  teamctx project knew its manager and, implicitly, anyone holding a clone — it
  had no idea who the team was, so contributions carried whatever
  `git config user.name` said and task owners were free text.
  Adding and removing are **manager-gated**. A member record reuses the actor
  key from `src/actor.js` rather than inventing an identity scheme, so a member
  joins up with contributions they have already made and with the `authorKey`
  grouping `teamctx stats` counts by. Members are project-wide: workstreams are
  a view over one repo, so per-workstream membership would enforce nothing.
  `--invite` / `invite: true` also invites a GitHub collaborator — via `gh`
  locally, or the caller's OAuth token when hosted, both of which already carry
  the `repo` scope that needs. Only a username can be invited; GitHub's
  collaborator endpoint takes no email address. The invitation is asynchronous
  and must be accepted, and a failed invite still leaves the member on the
  roster rather than discarding the manager's intent. `member rm` takes someone
  off the roster and deliberately does **not** revoke repository access.
- **Commits record an author separate from the committer.** The Git Data API
  has always accepted both; teamctx sent neither, so every hosted write was
  attributed to whoever's token made it and a whole team read as a single
  contributor in `git log`. The author is now the acting person, via the
  `<id>+<login>@users.noreply.github.com` form GitHub itself issues.
- **`get_connect_url`** over MCP, alongside `teamctx connect`. The manager is
  the one who hands the URL out and increasingly does it from a chat client,
  where the CLI is not reachable.

### Fixed
- **`config_set` reported success without persisting.** A hosted write lands in
  the session's in-memory copy of the repo, and this was the one mutating tool
  that never committed — so the request ended, the change was gone, and the tool
  said it had worked. Setting `deployUrl` from an assistant read back empty.
  Personal settings still do not commit: a display name is stored against the
  caller, and committing it would rename them for everyone.
  `reportBack` now says whether the change reached the repo, and `committed`
  reports the commit that was made rather than the one that was attempted. The
  tool description tells clients to read `reportBack` out verbatim, so a success
  string that did not depend on the write was a false success said aloud — which
  is how the missing commit went unnoticed in the first place.
- **`teamctx connect`** prints the URL a team member pastes into their AI
  client. Both halves of it already existed and nothing joined them: the
  deployment origin sits in `config.json`, the owner and repo in the git
  remote. Assembling them was left to whoever was handing the URL over, from
  memory — which is how it went the first time an invited member was walked
  through joining, live on a call. The repo is read from the remote rather than
  config so it stays right through a rename, and a trailing slash on the deploy
  URL is tolerated because it is pasted out of a browser as often as typed.
  New: `docs/mcp-join.md`, the same path written from the joining member's side.
  Part of #44.
- **Tasks over MCP.** All eight task commands are now tools: `list_tasks`,
  `get_task`, `task_add`, `task_done`, `task_reopen`, `task_assign`, `task_rm`
  and `task_compile`. The server described itself as covering the full CLI and
  omitted every one of them — which mattered because `task compile` is the
  command that turns shared context into something a person can act on, so a
  manager could run everything from their assistant right up to the point of
  doing the work.
  Only `task_rm` and `task_compile` are marked risky: one deletes with no undo
  short of a git revert, the other spends an AI call and overwrites an existing
  prompt. The rest are field updates on a small JSON file. **None are
  manager-gated** — tasks are work tracking rather than shared context, and
  gating them would stop someone managing their own work from their own
  assistant.
  `task_compile` returns the **compiled markdown**, not just a file path: an MCP
  caller is usually not on the machine holding the file, and the hosted server
  has no working copy at all. It skips the AI call and returns the cached prompt
  with `alreadyCompiled: true` when the workstream's Whys have not moved.
  `task_add` accepts `compile: true` so raising a task and compiling its prompt
  is one call rather than two — the common case in practice, kept opt-in because
  the second half is not free.
  Task operations moved to `cli/commands/task.core.js`, matching
  `contribute.core.js` and `review.core.js`, so the CLI and the server run the
  same code rather than two implementations.
- **A key the manager can share with everyone on a project.** The model-backed
  tools (`ask`, `contribute`, `reflect`, `role_add`, `suggest_*`) needed an AI
  provider key stored against the caller's own GitHub account. Most people on a
  project have neither: they reach it through an agent, and GitHub is where the
  project is *stored*, not who they are. Those tools therefore worked for
  whoever ran `init` and for nobody else. A key shared with `owner/repo` from
  the settings page is now used for any caller who has not brought one of their
  own — it never overrides a key that did arrive with the request, so a member
  paying their own way keeps paying their own way. Sharing needs write access to
  the repo, and only the person who shared a key can replace or remove it.
- **Per-user settings.** Identity and the active workstream are now resolved
  per person instead of being read from the committed `.teamctx/config.json`.
  A new actor context (`src/actor.js`) resolves who is calling — the GitHub
  account that completed OAuth on the hosted server, `git config user.name`
  on the CLI and stdio MCP, falling back to `config.me` — and a preference
  store (`src/prefs.js`) keeps their choices out of the repo: KV when hosted,
  a gitignored `.teamctx/.local/prefs.json` locally.
- `teamctx config manager --me` pins the approval gate to your own identity
  (`managerKey`), which no one else can claim. `@login` and a raw actor key
  also work. A project still holding a display name in `config.manager` keeps
  working, with a warning on every gated action — that form is advisory only,
  since anyone can set that name as their own.
- `config_set name` / `teamctx config name` sets the display name used on your
  own contributions. Personal: it is stored against you and never written to
  the repo. `teamctx config name --clear` drops the override so the name is
  derived from your identity again — and keeps following it if that identity
  changes. (A flag rather than an empty string: PowerShell discards `""`
  before the process sees it.)
- Contributions now carry an `authorKey` alongside `author`, so one person is
  counted once in the `## Contributors` roll-up even when their display name
  differs between the CLI (git name) and the hosted server (GitHub name).
- **`teamctx import <paths…>`** — turn a team's existing `.md` / `.txt` files
  into proposed contributions, so a new project does not start from a blank
  context tree. Each document becomes one contribution, distilled by the
  existing pipeline and left in the manager's review queue — import is not a
  second way into shared context, and nothing is ever applied directly. The
  contribution records which file it came from (`source: import:docs/plan.md`),
  so the audit trail points back at the artifact.
  `--dry-run` lists what would be imported without spending an AI call;
  `--workstream <id>` targets a specific workstream.
  Files that cannot be used (too large, empty, unsupported type) are reported
  with a reason before any distilling starts; a path that does not exist is an
  error rather than a silent no-op.
  Imported files are distilled as *documents* — asked for the whys, decisions
  and constraints that outlive the file, and told to ignore its structure — so
  headings and meeting dates do not become Why nodes. A document carrying no
  durable context adds nothing rather than being padded into a contribution.
  Within one run, each document is told what earlier ones already proposed, so
  three files describing the same decision produce one contribution rather than
  three near-duplicates for the manager to reject. Closes #20.
- **Import connectors.** `teamctx import --from <connector> <selector…>` — a
  connector turns a source into the documents import already knows how to
  distill, and nothing else: no AI calls, no queue writes, no dedupe, all of
  which are shared and already built. `auth → list → fetch`, with `list`
  separate so `--dry-run` can report what would be pulled without downloading
  it. Credentials come from the environment, never from the committed
  `config.json`.
  Local paths resolve to the built-in `folder` connector, so every import
  exercises the contract rather than leaving it to drift until the first remote
  source is written. Whatever a connector returns goes through the same
  document rules a local file does.
  `--since` bounds how far back a connector looks. Meaningless for a folder and
  the difference between a usable import and a drowned review queue for a chat
  or wiki source, so it sits on the shared surface rather than inside one
  connector.
  Individual sources (Slack, Drive, Microsoft 365, Dropbox, Notion, Coda) land
  one PR each on top of this. Design notes:
  [docs/proposals/import-connectors.md](docs/proposals/import-connectors.md).
  Closes #21.
- **Microsoft 365 connector.** `teamctx import --from m365 <sharepoint-url|onedrive-path>`
  — every document beneath a folder becomes one proposed contribution.
  Markdown and text are downloaded; Word documents are unpacked locally,
  because Microsoft Graph offers no conversion to text for any file type.
  Spreadsheets, decks, PDFs and binaries are skipped with a reason, decided
  from listing metadata so nothing unimportable is downloaded.
  `teamctx auth m365` asks whether the account is work or personal and requests
  the matching scopes. This matters: a personal Microsoft account cannot hold
  `Sites.Read.All`, and asking for it fails the whole consent rather than
  granting the rest — so a single hardcoded scope set would lock every consumer
  account out. The tenant that issued the token is saved so refreshes go back to
  the same endpoint, and the rotated refresh token Microsoft returns is kept.
  SharePoint URLs are decomposed into `/sites/{host}:/{path}` rather than sent
  through `/shares`, whose documented least-privileged permission is a *write*
  scope; `/shares` is used only for short links that carry no parseable
  structure. `--since` filters in memory, since `children` supports no
  `$filter`. Setup: [docs/import-m365.md](docs/import-m365.md). Design notes:
  [docs/proposals/import-m365.md](docs/proposals/import-m365.md). Closes #24.
- **Word documents can be read.** `src/formats/docx.js` extracts the text from a
  `.docx` with no new dependency — Node ships `zlib`, and the ZIP central
  directory is walked directly. Text deleted with track changes still on is
  dropped rather than stripped along with its tags: it remains in the file, and
  resurrecting a sentence someone removed on purpose would be worse than
  importing nothing. Field codes go too; inserted text is kept. Used by the
  Microsoft 365 connector, and available to the others.
- **`teamctx auth <connector>`** — log in to an import connector once and keep
  working. It runs the connector's login flow and saves the resulting long-lived
  credentials to `.env.local`.
  Without it, a connector's help can only end with some version of "exchange it
  once for a refresh token", which in practice means "write your own curl
  command" — so the contract gains an optional `authorize` alongside `auth`.
  Optional because it makes no sense for `folder`, and purely additive because
  `auth(env)` still reads the environment: credentials set by hand keep working
  and no existing connector changes. A connector supplies only the
  provider-specific parts; prompting, merging the env file and never printing a
  secret are shared.
  The env file is merged rather than rewritten, so a provider key already living
  there survives; it is written `0600`, only variable *names* are ever printed,
  and a failed login writes nothing. An existing value offered back as a prompt
  default is masked (`sl.u********TAIL`), so re-running the command never echoes
  a live credential into scrollback.
- **Slack connector.** `teamctx import --from slack <channel-id|message-link>`
  — a thread becomes one proposed contribution, because a thread has a topic
  and an ending and is where the reasoning lives. Standalone messages, joins,
  leaves and bot subtypes never reach the distiller; mentions and links are
  rendered as prose so it reads what a human would. Threads are imported
  oldest-first, so a decision is proposed by the thread where it was argued out
  and a later reminder of it adds only what is new.
  A pasted Slack "Copy link" works as a selector, which is how you import the
  one conversation you already know mattered. `--since` bounds the window
  (default 30 days).
  Credentials are the user's own token from `SLACK_TOKEN`, never a shipped app:
  since 29 May 2025 Slack limits distributed non-Marketplace apps to 1 request
  per minute on `conversations.history`, against 50+ for an app the user
  created themselves. Setup is in
  [docs/proposals/import-slack.md](docs/proposals/import-slack.md). Closes #22.
- **Notion connector.** `teamctx import --from notion <page-link|page-id>` — a
  page becomes one proposed contribution, and a *child* page becomes a separate
  one rather than being folded into its parent, so importing a handbook gives a
  manager one reviewable item per page instead of one the size of the handbook.
  Run it with no selector to import everything shared with your integration.
  (The connector honours a `since` window; the `--since` flag that reaches it
  from the command line lands with the Slack connector, #22.)
  Page content is a block tree rather than a body: `blocks/{id}/children`
  returns one level at a time, so blocks, nested toggles, lists, callouts,
  quotes, code and tables are walked and rendered as markdown for the distiller.
  Blocks carrying no text — images, embeds, breadcrumbs — are dropped the way an
  unsupported file inside a directory already is.
  Credentials are your own integration token from `NOTION_TOKEN`. A new
  integration can see nothing until you open a page in Notion and use
  ••• → Add connections; access then cascades to child pages, which means the
  explicit selection the connector contract asks for has already happened in
  Notion's own UI. Requests are paced to Notion's ~3/second and honour
  `Retry-After` on 429 and 529. Databases are reported as skipped rather than
  imported. Design notes:
  [docs/proposals/import-notion.md](docs/proposals/import-notion.md). Closes #26.
- **Coda connector.** `teamctx import --from coda <doc-link|page-link>` — a page
  becomes one proposed contribution. A pasted Coda URL carries both ids, so a
  doc link imports every page in the doc and a page link imports that page plus
  everything nested beneath it, however deep;
  with no selector it walks the docs your token can see. (The connector honours
  a `since` window; the `--since` flag that reaches it from the command line
  lands with the Slack connector, #22.)
  Coda exports markdown itself, so there is no rendering to get wrong — the
  connector runs the export job (begin, poll, download) and hands the result
  straight to the distiller. An export that fails or never finishes fails that
  one document rather than stalling the run, and pages with no exportable
  content (embeds, sync pages) are reported with a reason instead of arriving
  empty.
  Credentials are your own token from `CODA_TOKEN`, generated under Account
  settings → API settings. The export download lands on signed storage rather
  than `coda.io`, and that request deliberately carries no `Authorization`
  header. Requests are paced per rate-limit bucket, since Coda allows ~100 reads
  per 6 seconds against ~10 writes and beginning an export is a write. Design
  notes: [docs/proposals/import-coda.md](docs/proposals/import-coda.md).
  Closes #27.
- **Dropbox connector.** `teamctx import --from dropbox <path|file-id|shared-link>`
  — every document beneath a path becomes one proposed contribution. Markdown
  and text files are downloaded; Dropbox Paper docs are exported as markdown.
  Word documents are reported as skipped rather than half-imported: Dropbox has
  no text conversion, and `files/export` returns `docx` even for a Google Doc
  kept in Dropbox, so both routes need an OOXML reader that does not exist yet.
  Spreadsheets, decks, images and other binaries are skipped with a reason.
  Which files can be fetched, and how, comes from the listing itself —
  `is_downloadable` and `export_info.export_as` — rather than from a table of
  types this project would have to keep current.
  The whole tree arrives in one request (`recursive: true`), so there is no
  folder walk, and `--since` filters on `server_modified` in memory without
  costing an extra call. Oversized files are skipped from the listing, before
  anything is transferred.
  Shared links work, including listing inside a shared folder that is not in
  your own Dropbox. A Paper doc reached that way is reported as unexportable
  while listing rather than failing mid-import.
  Credentials come from `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET` and
  `DROPBOX_REFRESH_TOKEN` (or a short-lived `DROPBOX_ACCESS_TOKEN` on its own),
  exchanged lazily on the first request. `teamctx auth dropbox` obtains them:
  Dropbox's code flow needs no redirect URI, so it shows you a code to paste
  back and nothing on your machine listens on a port. Setup and troubleshooting:
  [docs/import-dropbox.md](docs/import-dropbox.md). Design notes:
  [docs/proposals/import-dropbox.md](docs/proposals/import-dropbox.md).
  Closes #25.
- **`teamctx stats`** — honest team numbers computed entirely from the repo's
  own history. No AI call, no network, no telemetry: contribution cadence by
  author and per week, approval flow with median review wait, days since the
  last contribution per workstream, and task flow. `--since` sets the window
  (default 28 days), `--workstream` narrows every metric rather than only the
  freshness rows, and `--json` prints the raw numbers. Also exposed read-only
  over MCP as `get_stats`, so a manager can ask their AI how the team's context
  habit looks and get grounded numbers instead of a guess.
  One person is counted once even when their display name differs between the
  CLI (git name) and the hosted server (GitHub name) — that is what `authorKey`
  was for.
  Approval latency comes from git rather than the audit log, because approving
  a contribution deletes its queue item and records nothing: there is no
  `approvedAt` anywhere, and `contributions.jsonl` never leaves `logged`. The
  commit that removed the queue file *is* the decision, so one
  `git log --diff-filter=AD` over `.teamctx/queue` yields queued-at and
  decided-at per item with no commit-message parsing. Where that history is
  unreachable — hosted mode has no working copy — those numbers come back
  `null` rather than `0`, since a zero would read as "nothing was ever
  approved". Design notes:
  [docs/proposals/local-metrics.md](docs/proposals/local-metrics.md).
  Closes #28.
  `--waits` lists every review wait, slowest first, marking which ended in a
  rejection; the default view shows the fastest-to-slowest range beside the
  median. A median alone cannot tell "everything reviewed within a day" apart
  from "everything reviewed in an hour except one that sat for a fortnight",
  and the second is the one worth acting on. `get_stats` returns the same list.
- **Google Drive connector.** `teamctx import --from gdrive <folder-link|file-link>`
  — every document beneath a folder becomes one proposed contribution. Google
  Docs are exported as markdown and Slides as text; uploaded `.md` and `.txt`
  are downloaded as they are. Drive has no recursive query, so subfolders are
  walked, and a file that lives in two folders at once is imported once.
  Everything else in a real Drive — photos, video, installers, PDFs, and
  spreadsheets, which Drive can only export as CSV — is reported as skipped with
  a reason. That decision is made from listing metadata, so nothing unimportable
  is ever downloaded and `--dry-run` costs one request for a whole folder.
  `--since` filters server-side on `modifiedTime`, and deliberately never
  filters folders: a folder's own timestamp does not move when a document inside
  it changes, so filtering them would hide the new work being asked for.
  There is no "import everything" form. Notion has one because a Notion
  integration only sees pages you connected by hand; `drive.readonly` sees your
  entire Drive, so the folder or file has to be named.
  Credentials come from `GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET` and
  `GDRIVE_REFRESH_TOKEN` (or a bare `GDRIVE_ACCESS_TOKEN` for an hour); the
  `GOOGLE_`-prefixed names are accepted as aliases, and the
  access token is exchanged lazily on the first request rather than in `auth`.
  `teamctx auth gdrive` obtains them: it prints the Cloud project and OAuth
  client setup, opens Google's consent screen against a listener bound to
  `127.0.0.1`, and exchanges the code. Google
  [removed the paste-a-code flow in 2023](https://developers.google.com/identity/protocols/oauth2/resources/oob-migration),
  so a loopback listener is the only supported desktop route — unlike Dropbox,
  which needs no redirect at all. The consent request asks for `access_type=offline`
  *and* `prompt=consent`: without the second, Google omits the refresh token on
  every authorization after the first, so re-running the command to repair a
  broken login would appear to work and change nothing.
  Drive is the one source with no token to copy, and the help warns that a
  consent screen left in "Testing" expires refresh tokens after seven days —
  which is what an `invalid_grant` a week later actually means.
  Setup and troubleshooting: [docs/import-gdrive.md](docs/import-gdrive.md).
  Design notes:
  [docs/proposals/import-gdrive.md](docs/proposals/import-gdrive.md). Closes #23.

### Changed
- **Contributions record where they came from in the git history.** The commit
  body carries `Source: import:docs/plan.md` (or `web`, `mcp`, and
  `import:<id>` for whatever a connector returns) on the queue commit and again
  when a manager approves it. Previously only `mcp` was named, and only on the
  applied path, so an imported contribution was indistinguishable from a typed
  one in `git log .teamctx/` — which is the audit trail, and what `teamctx
  stats` will walk. In the body rather than the subject: a remote id can run to
  `import:slack:C0421/p1699887654123456`, and truncating it to fit a subject
  destroys the one property worth recording, that you can follow it back to the
  artifact. A typed contribution still says nothing.
- `workstream_use` / `teamctx workstream use` now records a personal
  preference. It no longer writes `activeWorkstream` to the shared config, and
  no longer creates a commit — switching workstream stopped moving everyone
  else's default. `config.activeWorkstream` remains the project default for
  anyone who has not switched, so existing projects behave as before.
- `get_status` and `get_config` return `me` and `activeWorkstream` resolved
  for the calling user, with the repo's values under `projectDefaults`.
  `get_status.meSource` reports where the *name* came from (`override` when the
  user set their own), and `actorSource` where the caller was authenticated.
- `teamctx init` pre-fills the name prompt from the git identity and records
  the chosen handle as the initializer's own preference.

### Fixed
- `reflect` now rejects unknown workstream ids instead of creating empty
  workstream stubs.
- `teamctx pull` threw a `ReferenceError` when applying a contribution from
  another author — it compared against an undefined `me`.
- A saved AI provider key was applied against the provider named in the
  project's shared config rather than the one it belongs to — an OpenAI key
  was handed to the Anthropic client. The stored provider now travels with
  the key, and the model follows it.
- **The approval gate is now bound to an identity, not a display name.**
  `canApprove` compared `config.me` against `config.manager` — two strings from
  the same shared file — so on a multi-user deployment it let everyone through
  or nobody, depending on who ran `init`. It now compares the authenticated
  caller's actor key against `config.managerKey`.
- **`review_approve` / `review_reject` / `snapshot_approve` / `snapshot_reject`
  no longer accept an `author` argument.** It was a caller-supplied claim used
  as the identity for the gate check, so any hosted caller could pass
  `author: "<manager's name>"` and through. The gate now reads the
  authenticated actor and nothing else; `author` remains on `contribute` for
  attribution only, where it grants no authority.

## [0.3.0] - 2026-08-07

### Added
- **Hosted, multi-tenant MCP server.** Deploy once to Vercel and any number
  of users connect over `https://<deployment>/api/mcp/<owner>/<repo>` with
  zero local install — no tokens, no PATs, no files on their machine. Full
  OAuth 2.1 authorization server (`api/oauth-server.js`) proxying GitHub as
  identity provider, with dynamic client registration, PKCE, one-shot
  authorization codes, and rotating refresh tokens. A GitHub-backed storage
  adapter (`src/adapters/github.js`) reads and writes `.teamctx/` via the
  Git Data API for atomic, attributed commits — no server-side git clone.
  Per-request `AsyncLocalStorage` isolation for both the caller's GitHub
  session and their saved AI provider key, safe under Vercel Fluid Compute's
  instance reuse. Setup guide: [docs/mcp-hosted-setup.md](docs/mcp-hosted-setup.md).
  Self-hosting single-tenant (one deployment, one repo, env-var credentials)
  remains supported with no OAuth required.
- **Per-answer contribution attribution on `ask`.** Every
  `teamctx ask "..."` answer ends with a one-line summary of the
  contributors whose material the AI actually cited for this specific
  answer (capped at top 5). The tree passed to the AI is annotated with
  inline `[sources: c-x]` tags, and the AI is asked to end its answer with
  a `## Citations: c-x, c-y` block that teamctx parses and strips. No
  second API call.
- **`ask --audit`** expands the footer into the full source list for the
  contributions the AI cited — author, date, source system, decision tag,
  and text snippet, uncapped. Same one-call flow, richer rendering.
- **Compiled workstream markdown** gains a `## Contributors` section at
  the bottom, listing distinct authors with counts. Same source of truth
  as the `ask` footer.
- **MCP `ask` tool** gains an optional `audit: boolean` argument that
  mirrors the CLI flag.
- **Web `/ask` endpoint** accepts an `audit` field on the POST body
  (`true`/`1`/`on`/`yes` all count).
- **`teamctx reflect` preserves provenance.** When the AI-rewritten tree
  keeps a node id, the original `sourceContributionIds` are merged into
  the new node — reflection no longer loses the trail.
- **Docs**: `docs/audit.md` — end-user explainer with examples.
- **MCP full-surface**: the MCP server now exposes every mutating CLI command
  as a tool, so managers can drive teamctx from Claude Desktop / Code / Cursor
  with no terminal after the initial install + API key. New tools include
  `init`, `role_add`, `role_assign`, `workstream_split`, `workstream_use`,
  `review_approve`, `review_reject`, `snapshot_create`, `snapshot_approve`,
  `snapshot_reject`, `reflect`, `config_set`, plus read-only helpers
  `list_roles`, `list_snapshots`, `get_snapshot`, `get_current_snapshot`,
  `list_pending_reviews`, `get_status`, `get_config`, `suggest_roles`,
  `suggest_workstream_splits`.
- **Safety model** for MCP mutations: `⚠ RISKY:` preamble on every Tier 2
  tool description (so the client model warns the user before calling),
  manager-identity gate at the MCP boundary (`author` param must match
  `config.manager` when set), and a `reportBack` string on every mutating
  response the client is expected to relay to the user after the call.
- **Refactor**: every mutating CLI command extracted into a `.core.js` pure
  function that MCP and the CLI both call — same behavior, one code path.
- **Manager guide** `docs/mcp-manager-guide.md` — zero-terminal walkthrough
  with copy-paste prompts for the common flows (init, add role, contribute,
  review, snapshot, split).
- Bring-your-own-agent recipes: new `recipes/` folder with two tool-agnostic
  prompt templates (`author-contribution.md`, `cleanup-context.md`) and per-tool
  guides for Claude Code, Cursor, and ChatGPT. Copy-paste prompts that shape
  rough notes into well-formed contributions and clean up the shared tree
  before running `teamctx reflect`.
- **Tasks as first-class objects**: track units of work alongside Whys, Roles,
  and Decisions. `teamctx task add / list / show / done / reopen / assign / rm`
  are all cheap local file ops (no AI). Tasks live inline on their workstream
  file at `.teamctx/workstreams/<ws>.json` under a `tasks` array. A
  workstream without the field is treated as empty — no migration required.
- **On-demand task prompt compile**: `teamctx task compile <id> [--role <slug>]
  [--force]` generates an AI-ready markdown prompt file at
  `.teamctx/context/tasks/<task-id>.md`. Compile is the one command that
  costs an AI call. Skips re-compile if the workstream is unchanged since
  the last `compiledAt`; `--force` overrides.
- **`teamctx status`** now shows a `Tasks: N open, M done (K compiled)`
  line so the count is visible without opening any file.
- **`teamctx ask`** grounds against open tasks in the target workstream, so
  answers can reference in-flight work.
- **Docs**: `docs/tasks.md` — end-to-end explainer with the compiled file
  shape and command reference.

### Not shipping (deliberate)
- No MCP surface for tasks in this release — the CLI shape should settle
  first. A follow-up PR will expose `list_tasks`, `task_add`, `task_done`,
  `task_compile`, etc.
- No auto-regeneration of compiled task files on tree changes.
- No due dates, priorities, dependencies, or cross-workstream tasks.
- Per-sentence citation ("this claim came from contribution X"). Attribution
  is at the node level.
- Backfill of provenance on nodes that predate this feature — they simply
  show no contributors and audit-flags them as "unknown."
- A diff view of what each contribution changed in the tree.

### Changed
- **MCP `contribute` supersedes `submit_contribution`**: the new `contribute`
  tool accepts `apply` (default false = enqueue, true = write immediately),
  `decision`, and `workstream`. `submit_contribution` is kept as a deprecated
  alias with `apply: true` (matching the old immediate-apply behavior) and
  will be removed in a future release.
- **`get_context` response shape** stays as `{workstreams: [{id, tree}, ...]}`
  from the previous release; documented in
  [docs/mcp.md](docs/mcp.md#breaking-change--get_context-response-shape).

### Fixed
- **Citation anchoring**: `ask`'s citation parser now anchors on the last
  `## Citations:`-style block in the AI's response instead of the first,
  closing a truncation/forgery path where a cited contribution's own text
  quoting that heading could otherwise cut off the real answer or inject
  fake citations.
- **OAuth `redirect_uri` validation**: the token endpoint now checks the
  `redirect_uri` at code exchange against the one used at `/authorize`,
  rejecting mismatches. Defense-in-depth alongside the PKCE check that was
  already enforced end-to-end.
- **Atomic one-shot OAuth codes**: `kvTake` (used for authorization codes
  and pending-auth state) now does a single atomic `GETDEL` against the KV
  store instead of a get-then-delete, closing a narrow replay window under
  concurrent requests.

## [0.2.0] - 2026-07-21

### Added
- Open-source communication surface: roadmap, contributing guide, code of
  conduct, security policy, issue/PR templates, CI, and CODEOWNERS.
- `/ask` endpoint, minimal web UI, and `teamctx ask "<question>" [--role <slug>]`
  CLI command for asking questions grounded in team context.
- Manager approval queue: `teamctx contribute` now enqueues by default;
  `teamctx review list / approve / reject` CLI to gate contributions; rejected
  items archived under `.teamctx/rejected/` with an optional reason.
  `teamctx config manager <name>` sets an identity gate (unset = solo mode).
  New `--apply` flag on `contribute` preserves the old immediate-apply behaviour.
- Decisions as first-class objects: contributions now record a `source`
  (`cli` or `web`), and nodes backed by a `--decision` contribution render
  inline provenance markers (`*[decision — author, date, via source]*`) in
  `shared.md`, in every compiled role file, and in `teamctx ask` answers.
- `teamctx mcp` — an MCP server over stdio exposing `get_context`,
  `get_role_context`, `ask`, and `submit_contribution` for Claude Code, Claude
  Desktop, Cursor, and other MCP-aware clients. See [docs/mcp.md](docs/mcp.md).
- Context snapshots: `teamctx snapshot create / list / show / approve / reject /
  current` — freeze the whole shared context as a versioned checkpoint that the
  manager signs off on. Snapshots live under `.teamctx/snapshots/` with a
  `current.json` pointer to the last approved state. Git-style ID prefixes
  supported on all id-taking commands. Reuses the manager identity gate.
- Provider-agnostic AI layer — teamctx now runs on Anthropic (default),
  OpenAI, or Google Gemini via a shared `complete()` interface. Each
  provider reads its own API key from the environment.
- `teamctx config provider <anthropic|openai|gemini>` sets the active
  provider on an existing project; `teamctx init` also asks for it on new
  projects and shows that provider's model list.
- Per-provider curated model registry and lax model validation, so newly
  released models work without a package update.
- `teamctx workstream suggest | split | list | use` — AI clusters a project's
  Why/What/How tree into distinct sub-workstreams (e.g. product vs. tech);
  the manager accepts splits interactively and reassigns roles.
- `teamctx role assign <slug> --workstream <id>` and `--workstream <id>` on
  `contribute`, `ask`, `reflect`, and `role add`.
- Automatic one-time migration of `.teamctx/shared.json` →
  `.teamctx/workstreams/main.json` (and `context/shared.md` →
  `context/workstreams/main.md`) on first run against an existing project.

### Fixed
- **Queue + workstream:** `contribute --workstream <id>` now persists the target
  workstream on the queue item (and on the contribution audit log). Previously
  the target was silently lost between enqueue and approve.
- **Review approve + workstream:** `review approve <id>` now applies operations
  to the queue item's target workstream (defaulting to `main` for legacy queue
  items), regenerates only the role files bound to that workstream, and threads
  contributions into `serializeToMd` / `generateRoleFile` so decision markers
  render on approved contributions. Previously it always wrote to `main` and
  overwrote every role file — corrupting role files bound to other workstreams.
- **Snapshots + workstream:** `snapshot create` now captures every workstream
  in the project as an array on the snapshot object. Legacy snapshots with the
  old `shared` field still load and display as a single-workstream snapshot on
  `main`. Previously only `main` was captured — post-split projects produced
  empty snapshots.
- **MCP + workstream:** `submit_contribution` gained an optional `workstream`
  arg (defaulting to active workstream, then `main`); it now filters role-file
  regeneration to roles bound to the target and records `workstream` +
  `source: mcp` on the audit log. Two new read-only tools added for discovery:
  `list_workstreams` and `get_workstream({id})`. `teamctx status` now shows a
  per-workstream Why-node breakdown after migration and the active provider.

### Changed
- `teamctx contribute` no longer applies to shared context on submission by
  default — it enqueues under `.teamctx/queue/` and prints the review command.
  Pass `--apply` to keep the old behaviour.
- **MCP `get_context` response shape** is now `{workstreams: [{id, tree}, ...]}`
  (whole-workspace) instead of a single tree. This is an intentional breaking
  change for MCP callers — keeping the main-only response would silently
  mislead callers in workstream-migrated projects. Adapt: read
  `data.workstreams[0].tree.whys` instead of `data.whys`, or call
  `get_workstream({id: 'main'})` for the single-tree shape.

## [0.1.0] - 2026-06-14

### Added
- Initial release: `teamctx` CLI and Vercel API for AI-native team context.
