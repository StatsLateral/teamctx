# Write-tool field audit — send only what the action needs (#348)

Source: OpenAI, "Risks and safety" in the MCP docs. An MCP server can ask a
client for more than an action needs — their example is a flight lookup that
asks for the whole conversation and the user's home address. Several teamctx
write tools take free text. This audit records, for every write tool, why each
input exists, narrows the ones that invited more than they needed, and adds to
the tool descriptions the instruction to send only what the task needs.

No new secret detector is built here. The existing scanner from #252
(`scanForSecrets` / `redactSecret` in `src/secret-scan.js`) stays the one place
secrets are caught; wiring it into the free-text write paths is a later step,
noted under "Not doing here".

## The audit

Every field of every write tool, and why it is needed. "Keep" means the field
is the minimum the action needs; "Narrow" means it stayed but its description
now steers the caller away from over-collecting.

### `contribute` (and its deprecated alias `submit_contribution`)

| Field | Why it is needed | Verdict |
|-------|------------------|---------|
| `text` | The work itself — the whole point of the call. | Keep, + guidance: only what the project needs, not the whole conversation. |
| `workstream` | Routes the contribution to one part of the work. | Keep |
| `author` | teamctx already records the signed-in caller; this only lets a person's own script attribute the work to someone else. An assistant filling it invites a wrong or spoofed name. | Narrow: tell the caller to leave it out. |
| `decision` | Marks the contribution as a committed decision. | Keep |
| `apply` | A manager's immediate write, skipping review. | Keep |
| `sources` | Links + one-line summaries of connected-tool items read to write this. Already forbids contents and tokenised links. | Keep (already minimal) |

### `task_output`

| Field | Why it is needed | Verdict |
|-------|------------------|---------|
| `id` | Which task the output belongs to. | Keep |
| `body` | The output itself. | Keep, + guidance: the deliverable only, not the whole conversation. |
| `title` | A short label for the output list. | Keep |
| `prompt` | What was asked for, as context. Worded "what the person asked for", it invited pasting the conversation. | Narrow: a short line on what was asked, not the conversation. |
| `notes` | The person's own notes, kept apart from the output. | Keep |
| `basedOn` | The earlier output this carries on from. | Keep |

### `task_submit`

| Field | Why it is needed | Verdict |
|-------|------------------|---------|
| `id` | Which task to submit. | Keep |
| `outputs` | Which saved outputs to submit. | Keep |
| `message` | The person's own note to the manager, passed on as written. | Keep |

### `request_upload`

| Field | Why it is needed | Verdict |
|-------|------------------|---------|
| `id` | Which task the upload is an output of. | Keep |
| `name` | The file name, kept on the stored output. | Keep |
| `title` | A title for the output; defaults to the file name. | Keep |
| `notes` | The person's own notes. | Keep |
| `size` | Lets an over-limit file be refused before the bytes are sent. | Keep |

No free text here beyond the person's own `notes`: the bytes never pass through
the assistant, so there is nothing to over-collect.

### `member_add`, `member_scope`, `member_external`, `member_rm`

| Field | Why it is needed | Verdict |
|-------|------------------|---------|
| `ref` | Identifies the person — username, email, or roster name. | Keep |
| `name` (`member_add`) | Their display name on the roster. | Keep |
| `workstreams` (`member_add`, `member_scope`) | Which parts of the work they may reach. | Keep |
| `invite`, `external`, `permission` (`member_add`) | Repository invite, how they are listed, repo permission. | Keep |
| `external` (`member_external`) | Lists them as external, or puts them back. | Keep |

The member tools take only identifiers and structural flags — no free text, so
nothing to narrow.

## Changes made

1. **`author` (`contribute`, `submit_contribution`)** — description now tells the
   caller to leave it out; teamctx records the signed-in caller, and only a
   person's own script sets it.
2. **`prompt` (`task_output`)** — description narrowed to a short line on what was
   asked, not the conversation.
3. **Free-text guidance** — `contribute.text`, `task_output.body`, and the
   `contribute` / `task_output` tool descriptions now say to send only what the
   project or task needs, not the whole conversation or unrelated personal or
   sensitive detail.

No field was removed: each one is the minimum its action needs once narrowed.

## Not doing here

- **Scanning free text for secrets.** Reuse `scanForSecrets` on
  `contribute.text` / `task_output.body` once #252 has merged, rather than
  forking its code while that PR is still in review.
- **The sibling file-attach tools** (`attach_file_from_url`, `task_attach_link`)
  carry the same `prompt` field; they are outside this issue's list and keep
  their wording for now. The same guidance applies to them.
