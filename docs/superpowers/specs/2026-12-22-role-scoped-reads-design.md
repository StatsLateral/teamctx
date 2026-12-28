# Limit what a stolen read exposes: role-scoped reads and the external-member decision

Issue: #350. Branch: `feat/role-scoped-reads`.

## Why

OpenAI's MCP "Risks and safety" guidance describes the sharpest cross-MCP
danger: an injected instruction arriving through one connector (email, web,
chat) that makes the assistant read teamctx and send it out through another.
teamctx cannot see the other connectors, but it can hold two lines of defence
that make a stolen read worth less:

1. **A read returns only what the caller's identity may see.** If a contractor's
   assistant is steered into reading the project, it can only exfiltrate the
   part of the project that contractor was already trusted with — not the whole
   tree.
2. **Managers are told to grant the least access each person needs, and to
   connect teamctx only in assistants they trust.**

This is the companion to #347 (tell the assistant stored content is data) and
#349 (teach the user the risk). #347 addresses the instruction; this addresses
the blast radius if the instruction is followed anyway.

## What is already true

Read-scoping is not new work — it is already enforced, server-side, from the
authenticated caller. `scopeFor(config, actor, { isManager })` in
`src/member-scope.js` derives the allowed workstreams from the roster entry that
matches the caller's proven identity, and every read tool applies it:
`get_context`, `my_brief`, `list_records`, `get_record`, `record_history`,
`get_workstream`, `get_role_context`, `list_roles`, `list_snapshots`,
`get_snapshot`, `list_pending_reviews`, `get_status`. The caller cannot widen it
by passing arguments — the scope comes from who they are, not from what they
send.

This already follows the pattern the issue asks us to reuse rather than
reinvent: scope is bound to the authenticated identity, and agent tokens already
take an optional per-workstream limit (`AGENTS.md`). There is no new permission
model to design.

What this issue adds is **confidence that the boundary holds for every kind of
caller**, written down as a per-role test, plus the **manager-facing guidance**
and the **recorded decision** below.

## The decision: external members stay advisory

The issue asks us to decide, before building, whether full-project read access
should need an explicit grant for external members (`member_external`).

**Decision: no. `external` stays an advisory label, not a gate. The one
mechanism for limiting reads is `member_scope`, and least-privilege is the
documented default the manager applies.**

Why not an automatic lock-out for external members:

- **It would duplicate a mechanism that already exists.** `member_scope` already
  narrows any member — internal or external — to the workstreams they need. A
  second, external-only rule would be a parallel path doing the same job, and
  parallel paths drift (#75).
- **It would break existing external members on upgrade.** An external member
  added before this change would silently lose access the next time they
  connect. A member quietly scoped to less than the manager intended is the
  exact failure `member-context-gate` warns against: nobody finds out until the
  person cannot see something they were meant to.
- **It would collide with a deliberate rule.** `memberWorkstreams` treats an
  empty or unreadable scope as project-wide, precisely so a scope that fails to
  parse never becomes a silent lock-out. An "external means empty scope means
  nothing" default would invert that rule for one class of member.
- **It would imply a wall that does not hold for everyone.** Scope binds a
  hosted (Google) member, for whom the server is the only path. It is decorative
  for anyone holding a clone, who reads every file directly. An automatic gate
  would read as a guarantee it cannot make.

The enforceable improvement is therefore **tested role-scoped reads plus
guidance**, not a new gate. A manager who wants an advisor to see only one part
of the work says so with `member_scope`, the same call that scopes anyone — and
the manager guide now tells them to.

If a future project genuinely needs a stronger default for externals, #111 (the
read log) is the better next step: see who read which part, rather than guess.

## What changes

### 1. Per-role read tests

One test file, `mcp/role-scoped-reads.test.js`, asserting the boundary of
`my_brief` and `get_context` for each kind of caller, so the matrix is legible
in one place:

- **Manager** — unscoped; reads the project and every workstream.
- **Project-wide member** — unscoped; reads the project and every workstream.
- **Scoped member** — reads the project tree and their own workstream(s) only; a
  sibling workstream is absent, and `scopedTo` names the limit.
- **External member** — behaves exactly as their scope says, external or not:
  unscoped reads everything, scoped reads only their part. This is the recorded
  decision, pinned as a test.
- **Agent** — scoped the same way a person is, through the same `scopeFor`.

These assert what the existing scoping already does; the file exists so the
decision and the boundary cannot regress unnoticed.

### 2. Manager-facing guidance

`docs/mcp-manager-guide.md` gains a short "bring someone in with the least access
they need" workflow: scope people — especially outside advisors and contractors
— to just their workstreams with `member_scope`, and connect teamctx only in
assistants you trust, because an assistant also holding an email or web
connector could be steered by a malicious message into reading the project and
sending it out. A one-line pointer to the same idea sits by the setup steps.

## Out of scope

- **The user-facing safety page and the warning shown at connect time** are
  #349's docs. This issue puts the concise manager guidance where #350 names it
  (the manager guide and setup); it does not build #349's page.
- **A read log (#111)** stays parked. This issue notes it as the better next
  step if a project ever needs a stronger external default, and builds none of
  it.
- **Any new permission model.** The decision above is explicitly not to add one.

## Verification

- `get_context` and `my_brief` for a scoped member return the project tree and
  their own workstream only; a sibling is absent and `scopedTo` names the scope.
- The same two for a manager and for an unscoped member return every workstream,
  with no `scopedTo`.
- An external member with no scope reads everything; an external member with a
  scope reads only their part — the recorded decision, pinned.
- An agent is scoped through the same path as a person.
- The manager guide and setup name least-privilege scoping and trusted-assistant
  connection, in plain words, with no teamctx vocabulary.
