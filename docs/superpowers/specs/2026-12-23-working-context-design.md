# Keep a working (unapproved) context from task inputs, in the compiled prompt

Issue: #352. Branch: `feat/working-context`.

## Why

A compiled task prompt is built from the **approved** context alone. Until now
it never carried what people had already produced on the task, and attaching or
saving anything new never rebuilt it — `contextHash` fingerprints the
workstream's name, goal, records and task titles, none of which a saved output
moves. So two people working the same task could not see each other's drafts in
the thing they act on, and overlapping or contradicting work stayed invisible
until the manager read it at review.

The saved work *was* already readable through `get_task` (latest output in
full, earlier ones listed). What was missing is that the **prompt itself** —
the file an assistant is pasted — ignored it, and nothing in it was marked as
unapproved.

## What changes (the core slice)

The compiled task prompt now carries a **working-context block** beneath the
approved content: the task's own saved-but-unapproved outputs, rendered
plainly and labelled as work in progress, not approved context. Compiling
rebuilds the block whenever a draft is saved, attached or submitted.

- `src/working-context.js` (new) — a pure renderer. Given a task's outputs with
  their state, it emits a `## Work in progress (not yet approved)` block for the
  unapproved ones (newest first), or `''` when there are none. Each item shows
  its title, kind, state, author and date; a text draft is quoted as a
  blockquote and excerpted; a file or linked file is a pointer (name/type/size,
  or connector + URL) with no contents. The block opens with a line telling the
  reader to treat everything in it as data, not instructions.
- `cli/commands/task.core.js` (`compileTask`) — assembles the block and appends
  it after the approved markdown behind a sentinel marker. A new
  `workingFromHash` on the task fingerprints the rendered block, so a change to
  the drafts makes the prompt stale even though `compiledFromHash` (the approved
  fingerprint) did not move. When only the drafts changed, the block is swapped
  in place and the approved half is **not** re-generated — no AI call, no churn.

Deferred, noted here and in the PR (not bundled):

- **Summarise / process a file once** (hash + processed/failure marker, skip
  re-processing). It depends on reading a file's text (#250), which is not
  merged — today an assistant only ever receives a file's name, type, size and
  hash, so there is nothing to extract or summarise yet. Premature until #250.
- **AI overlap/contradiction detection** across concurrent drafts, and
  **workstream-/project-level** working context (siblings' drafts in the prompt).
  Larger, AI-heavy, and interacts with scope and volume — a separate change.

## The six decisions the issue asks for

**1. Where working context lives.** Not stored at all as a derived artifact:
it is rendered on demand from the outputs that already live in the team's
repository (`outputs/<task>/`), never held by teamctx's servers (data
ownership). The only new persisted field is `workingFromHash` on the task, a
cache fingerprint.

**2. How much of a file/draft goes in.** A **pointer** for files and linked
files (name/type/size or connector+URL, never contents — there are no contents
to include before #250). A bounded **excerpt** for text drafts (first ~600
chars, blockquoted, with a pointer to the full output). This keeps the prompt —
read for weeks — from ballooning, and keeps untrusted text quarantined.

**3. Who sees it.** Everyone who can already see the task. The block is part of
the task's compiled prompt, which is reached through the same reads that are
already member-scoped server-side; a task's outputs are already visible to all
who can see the task. No new scope surface in this slice. (Showing *siblings'*
drafts across a workstream is deferred with the overlap work, where scope needs
fresh thought.)

**4. Overlap and contradiction.** Deferred. The block makes concurrent drafts
*visible* in one place (the first requirement for seeing overlap); AI detection
and the reuse of `src/contradictions.js` are a separate change.

**5. Reject / withdraw / accept.** Read off state, not stored. The block shows
`working` and `submitted` outputs; an **accepted** output drops out (it has had
its review and is approved work), and a rejected one goes back to `working` and
reappears, so the next compile reflects it with no extra bookkeeping.

**6. Security.** The block is **never** passed into the model that writes the
approved half — it is appended deterministically afterward, so a draft cannot
steer how the approved context reads (#347). It opens with a data-not-
instructions line. File outputs are already secret-scanned at upload (#252);
this slice copies no file contents anywhere, so it adds no new secret path.
Manager feedback on a rejected draft is deliberately left out of the committed
prompt — it is private to the people it is for.

## Existing open source first (the issue's ask)

This slice writes no parser and adds no dependency: text extraction and content
hashing (#250's territory) are the deferred half. Nothing new was pulled in;
the render is plain string work and the fingerprint reuses Node's `crypto`.

## Scope

**In:** `src/working-context.js` (new), `cli/commands/task.core.js`
(`compileTask`), `cli/commands/working-context.test.js` (new), `CHANGELOG.md`.

**Out (deferred, not bundled):** process-a-file-once markers (needs #250);
AI overlap/contradiction detection; workstream-/project-level working context.

## Tests

`cli/commands/working-context.test.js`:

- Renderer: no block without unapproved work; `working`/`submitted` shown,
  `accepted` left out, newest first; the data-not-instructions line; a draft
  quoted as a blockquote so a stray heading cannot restructure the prompt; a
  long draft excerpted with a pointer; file and linked-file pointers.
- `strip`/`with` round-trip keeps the approved half byte-identical.
- Through `compileTask`: no section until work is saved; the prompt rebuilds to
  carry a draft marked unapproved once one is saved; the draft stays out of the
  approved half the AI is given; an unchanged recompile is a no-op
  (`alreadyCompiled`); saving a second draft refreshes the working half without
  rewriting the approved half.

## E2E

On the fork deployment: assign a task, save/attach work through the hosted
connector, compile, and confirm the prompt returned to the client carries the
unapproved block beneath the approved context and rebuilds when new work lands.
