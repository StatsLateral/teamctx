# Declare read/write/destructive annotations on every MCP tool

Issue: #346. Branch: `feat/tool-annotations`.

## Why

A connected client (Claude, ChatGPT, any MCP host) is shown teamctx's ~54 tools
with a name, a description and an input schema — and nothing that says which ones
only read and which change the project. The MCP spec has a field for exactly
this, `annotations`, and clients use it to decide when to pause and ask the
person before a call. teamctx declares none, so every tool looks alike. OpenAI's
"Risks and safety" guidance (the issue's source) leans on the client surfacing
write actions for review; without annotations it cannot.

## What changes

Metadata only — no behaviour, no new dependency (the SDK already defines the
fields). `toolsFor()` returns the tool objects straight to `tools/list`, so an
`annotations` object added to each definition flows through unchanged.

1. **An `annotations` block on every tool** in `TOOLS` (`mcp/server.js`) and on
   each of the three `AGENT_TOOL_DEFS`, using the SDK's own field names:
   `readOnlyHint`, `destructiveHint`, `idempotentHint`.
2. **A test** that fails if any registered tool (in either set) is missing its
   annotations, and that cross-checks a read-only tool against a known-writer
   list so a writer can never be marked read-only.
3. **`docs/mcp.md`** marks each tool read or write.

The SDK fields, for reference:

| Field | Meaning | Default |
| --- | --- | --- |
| `readOnlyHint` | the tool does not modify the project | false |
| `destructiveHint` | if it writes, the change is hard to undo | true (only read when not read-only) |
| `idempotentHint` | calling again with the same args adds nothing | false (only read when not read-only) |

## The categorisation

**Read-only (`readOnlyHint: true`)** — return data, touch nothing:
`get_context`, `list_workstreams`, `get_workstream`, `list_records`,
`get_record`, `record_history`, `get_role_context`, `list_roles`,
`list_snapshots`, `get_snapshot`, `get_current_snapshot`, `list_pending_reviews`,
`my_brief`, `get_status`, `get_connect_url`, `get_config`, `get_stats`,
`list_tasks`, `list_members`, `get_task`.

**Writes (`readOnlyHint: false`)** — everything else: `contribute`,
`submit_contribution`, `task_output`, `task_attach_link`, `request_upload`,
`task_add`, `task_submit`, `task_done`, `task_reopen`, `task_assign`,
`task_link`, `init`, `role_add`, `role_assign`, `workstream_add`,
`workstream_use`, `review_approve`, `review_reject`, `snapshot_create`,
`snapshot_approve`, `snapshot_reject`, `manager_add`, `manager_remove`,
`manager_transfer`, `repair_manager_gate`, `set_review_policy`, `config_set`,
`member_add`, `member_scope`, `member_external`, `member_rm`, `task_rm`,
`task_compile`.

**Destructive (`destructiveHint: true`)** — irreversibly remove or replace data,
or hand over control. The issue names: `task_rm`, `member_rm`, `manager_remove`,
`manager_transfer`, `review_approve`. I would add two that are equally one-way:
`review_reject` (discards a queued contribution) and `snapshot_reject`.
Everything else that writes is additive or reversible (`task_done` ↔
`task_reopen`), so `destructiveHint: false`.

## The decisions, and what I recommend

**1. `task_compile` is a write, not a read — against the issue's wording.** The
issue lists `task_compile` under reads, but the code commits: on anything but a
cache hit it writes the compiled prompt and the task's compile stamp and runs
`commitAndPush` (`cli/commands/task.core.js:934-941`). The issue's own rule says
a tool that writes anything must never be marked read-only. **Recommend:**
`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true` (same
inputs recompile to the same prompt; a cache hit is a no-op). I will note the
divergence in the PR so the issue author sees why.

**2. `ask`, `suggest_roles`, `propose_structure` — AI-spend, not repo writes.**
These answer or draft; they do not change governed context, but each spends an
AI call on the project's key (a real, metered side effect). **Recommend:** not
read-only (`readOnlyHint: false`) — marking them read-only would tell a client
"safe, no need to surface," which undersells a call that costs the project
money — with `destructiveHint: false`, `idempotentHint: false`. I will confirm
each handler commits nothing before finalising. If you would rather treat
"spends tokens but writes no data" as read-only, say so and I will flip these
three.

**3. `idempotentHint`.** Set it meaningfully only where a repeat with the same
args reaches the same end state:
idempotent — `task_done`, `task_reopen`, `task_assign`, `task_link`,
`role_assign`, `workstream_use`, `member_scope`, `member_external`, `member_rm`,
`task_rm`, `manager_remove`, `set_review_policy`, `config_set`,
`repair_manager_gate`, `task_compile`; not idempotent — everything else,
including `snapshot_approve` (it throws on an already-approved snapshot rather
than no-op'ing) and the creations/appends (`contribute`, `task_output`,
`task_add`, `snapshot_create`, `role_add`, `workstream_add`, `member_add`,
`init`, …). Where a call's repeat-effect is genuinely unclear it stays `false`
(the safe default) rather than a guess.

**4. Out of scope — the other two SDK hints.** The spec also has `openWorldHint`
(touches external systems) and `annotations.title` (a human label). The issue
asks only for the three write/read hints, so I propose leaving these out and not
expanding the task. Easy to add later if wanted.

## Existing open source first (the issue's ask)

Annotations are part of the MCP spec and the official TypeScript SDK
(`@modelcontextprotocol/sdk`, already a dependency). This reuses the SDK's field
names exactly — `readOnlyHint`, `destructiveHint`, `idempotentHint` — and invents
nothing. The three-hint set and their "hint, not guarantee" semantics come
straight from the spec's tool-annotations section.

## Scope

**In:** `mcp/server.js` (annotations on `TOOLS` and `AGENT_TOOL_DEFS`),
`mcp/server.test.js` (or a new `mcp/annotations.test.js`), `docs/mcp.md`.

**Out (sibling issues — mention, not bundle):** the data-not-instructions rule
(#347, already on its own branch); over-collection audit (#348); safety page
(#349); role-scoped reads (#350).

## Tests

A new describe block (likely `mcp/server.test.js`):

- Every tool in `TOOLS` and every `AGENT_TOOL_DEFS` entry has an `annotations`
  object with a boolean `readOnlyHint`.
- A write tool (`readOnlyHint: false`) also sets boolean `destructiveHint` and
  `idempotentHint`.
- A known-writer list (the write set above) is asserted to be `readOnlyHint:
  false` — so renaming or adding a writer and marking it read-only fails the
  build, satisfying the issue's "never read-only if it writes" rule.

## E2E

A real `tools/list` over the SDK transport (as for #347's `initialize` probe)
confirming the annotations reach a connected client on each tool, for both the
attended and agent tool sets.
