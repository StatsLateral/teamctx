import { describe, it, expect } from 'vitest';
import { toolsFor } from './server.js';

/**
 * #346: every registered tool declares MCP annotations so a client can tell a
 * read from a write and decide when to ask the user to confirm. These guard
 * three things: the annotations are present and well-typed on every tool
 * (attended and agent), a known data-writer is never advertised as read-only,
 * and the irreversible tools are marked destructive.
 */

const attended = toolsFor(null);
const agent = toolsFor({ agent: { id: 'probe-agent' } });
const all = [...attended, ...agent];

// The tools that change governed project data. Kept here independently of
// server.js so mis-marking one read-only fails the build (the issue's "never
// read-only if it writes anything" rule). ask/suggest_roles/propose_structure
// are intentionally left out: they write no data, only spend an AI call.
const KNOWN_WRITERS = [
  'contribute', 'submit_contribution', 'task_output', 'task_attach_link',
  'request_upload', 'task_add', 'task_submit', 'task_done', 'task_reopen',
  'task_assign', 'task_link', 'task_compile', 'init', 'role_add', 'role_assign',
  'workstream_add', 'workstream_use', 'review_approve', 'review_reject',
  'snapshot_create', 'snapshot_approve', 'snapshot_reject', 'manager_add',
  'manager_remove', 'manager_transfer', 'repair_manager_gate', 'set_review_policy',
  'config_set', 'set_my_name', 'member_add', 'member_scope', 'member_external',
  'member_rm', 'task_rm',
];

const byName = name => all.find(t => t.name === name);

describe('every tool declares read/write annotations (#346)', () => {
  it.each(all.map(t => [t.name, t]))('%s has a boolean readOnlyHint', (_name, tool) => {
    expect(tool.annotations, 'missing annotations').toBeTypeOf('object');
    expect(tool.annotations.readOnlyHint).toBeTypeOf('boolean');
  });

  it('a write tool also declares boolean destructiveHint and idempotentHint', () => {
    for (const tool of all) {
      if (tool.annotations.readOnlyHint) continue;
      expect(tool.annotations.destructiveHint, `${tool.name}.destructiveHint`).toBeTypeOf('boolean');
      expect(tool.annotations.idempotentHint, `${tool.name}.idempotentHint`).toBeTypeOf('boolean');
    }
  });
});

describe('a writer is never marked read-only', () => {
  it.each(KNOWN_WRITERS)('%s is not read-only', (name) => {
    const tool = byName(name);
    expect(tool, `tool ${name} not registered`).toBeTruthy();
    expect(tool.annotations.readOnlyHint, `${name} must not be read-only — it writes`).toBe(false);
  });

  it('task_compile is a write, not a read, because it commits a compiled prompt', () => {
    // The issue lists task_compile under reads, but its own rule forbids marking
    // anything that writes as read-only, and task_compile commits. The rule wins.
    expect(byName('task_compile').annotations.readOnlyHint).toBe(false);
  });

  it.each(['ask', 'suggest_roles', 'propose_structure'])(
    '%s is not read-only — it writes no data but spends the project AI budget',
    (name) => {
      // These are the one category the issue does not list. They must not drift
      // into read-only, or a client would treat a metered, money-spending call as
      // a safe no-confirm read (design decision #2).
      const a = byName(name).annotations;
      expect(a.readOnlyHint).toBe(false);
      expect(a.destructiveHint).toBe(false);
    },
  );
});

describe('the irreversible tools are marked destructive', () => {
  it.each([
    'task_rm', 'member_rm', 'manager_remove', 'manager_transfer',
    'review_approve', 'review_reject', 'snapshot_reject',
  ])('%s is destructive', (name) => {
    expect(byName(name).annotations.destructiveHint).toBe(true);
  });

  it('an additive or reversible write is not destructive', () => {
    for (const name of ['contribute', 'task_output', 'task_add', 'task_done', 'task_reopen']) {
      expect(byName(name).annotations.destructiveHint, `${name}`).toBe(false);
    }
  });

  it('snapshot_approve is reversible and not a clean no-op: not destructive, not idempotent', () => {
    // It repoints the current-approved snapshot (reversible by approving another)
    // and throws on an already-approved id rather than no-op'ing.
    const a = byName('snapshot_approve').annotations;
    expect(a.destructiveHint).toBe(false);
    expect(a.idempotentHint).toBe(false);
  });
});

describe('reads are read-only', () => {
  it.each(['get_context', 'list_records', 'get_task', 'my_brief', 'get_status', 'manager_list'])(
    '%s is read-only',
    (name) => {
      expect(byName(name).annotations.readOnlyHint).toBe(true);
    },
  );

  it('an agent sees annotated tools too', () => {
    expect(agent.map(t => t.name).sort()).toEqual(['contribute', 'my_brief', 'task_done']);
    expect(byName('my_brief').annotations.readOnlyHint).toBe(true);
    expect(byName('contribute').annotations.readOnlyHint).toBe(false);
  });
});
