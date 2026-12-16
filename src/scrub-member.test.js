import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./storage.js', () => {
  const state = { config: null, trees: {}, md: {}, roleMd: {} };
  return {
    __state: state,
    readConfig: vi.fn(() => state.config),
    writeConfig: vi.fn((c) => { state.config = c; }),
    readTree: vi.fn((t) => state.trees[t ?? '__project__'] ?? null),
    writeTree: vi.fn((t, v) => { state.trees[t ?? '__project__'] = v; }),
    listWorkstreamIds: vi.fn(() => Object.keys(state.trees).filter(k => k !== '__project__')),
    readTreeMd: vi.fn((t) => state.md[t ?? '__project__'] ?? null),
    writeTreeMd: vi.fn((t, c) => { state.md[t ?? '__project__'] = c; }),
    readRoleFile: vi.fn((slug) => state.roleMd[slug] ?? null),
    writeRoleFile: vi.fn((slug, c) => { state.roleMd[slug] = c; }),
  };
});

import * as storage from './storage.js';
import { scrubMemberFromProject, opaqueKey } from './scrub-member.js';

const EMAIL = 'priya@example.com';

beforeEach(() => {
  // An email member, already filtered out of `members` by removeMember, but
  // still referenced as the person who added someone else.
  storage.__state.md = {
    __project__: `# Ledger\n\nDecided by ${EMAIL}.\n`,
    core: `## Tasks\n- 1.1 Zoe plan — Owner: ${EMAIL}\n`,
  };
  storage.__state.roleMd = { growth: `Head of Growth\nTask owner: ${EMAIL}\n` };
  storage.__state.config = {
    managerKey: 'git:mgr@example.com',
    roles: [{ slug: 'growth', name: 'Head of Growth' }],
    members: [{ key: 'github:9', name: 'Sam', addedBy: `git:${EMAIL}` }],
  };
  storage.__state.trees = {
    __project__: null,
    core: {
      id: 'core',
      records: [{ id: 'd1', author: { key: `git:${EMAIL}`, name: EMAIL } }],
      tasks: [{
        id: 't1', owner: EMAIL, ownerKey: `git:${EMAIL}`,
        addedBy: { key: `git:${EMAIL}`, name: EMAIL },
        statusLog: [{ did: 'done', by: { key: `git:${EMAIL}`, name: 'Priya' } }],
      }],
    },
  };
  vi.clearAllMocks();
});

describe('opaqueKey', () => {
  it('is deterministic, prefixed, and does not contain the address', () => {
    const k = opaqueKey('A@Example.com');
    expect(k).toBe(opaqueKey('a@example.com'));   // case-insensitive, stable
    expect(k).toMatch(/^removed:[0-9a-f]{16}$/);
    expect(k).not.toContain('example.com');
  });
});

describe('scrubMemberFromProject', () => {
  it('re-points git:<email> keys and rewrites name==email, across config and trees', () => {
    const r = scrubMemberFromProject({ teamctxDir: 'x', email: EMAIL });
    const opaque = opaqueKey(EMAIL);

    // addedBy reference on the other member is re-pointed, their name untouched.
    expect(storage.__state.config.members[0]).toEqual({ key: 'github:9', name: 'Sam', addedBy: opaque });

    const task = storage.__state.trees.core.tasks[0];
    expect(task.owner).toBe('a teammate');
    expect(task.ownerKey).toBe(opaque);
    expect(task.addedBy).toEqual({ key: opaque, name: 'a teammate' });
    // A nested statusLog entry is reached too; a real name (not the address) stays.
    expect(task.statusLog[0].by).toEqual({ key: opaque, name: 'Priya' });
    // A governed record's author is reached.
    expect(storage.__state.trees.core.records[0].author).toEqual({ key: opaque, name: 'a teammate' });

    expect(r.files).toEqual(expect.arrayContaining(['config', 'core']));
    expect(r.scrubbed).toBeGreaterThan(0);
    expect(JSON.stringify(storage.__state)).not.toContain(EMAIL);
  });

  it('scrubs the compiled markdown too — trees, project, and role files (#357)', () => {
    // The committed .md is what a reader sees; a tree write alone leaves it stale.
    scrubMemberFromProject({ teamctxDir: 'x', email: EMAIL });
    expect(storage.__state.md.__project__).not.toContain(EMAIL);
    expect(storage.__state.md.core).not.toContain(EMAIL);
    expect(storage.__state.md.core).toContain('a teammate');
    expect(storage.__state.roleMd.growth).not.toContain(EMAIL);
    expect(storage.writeTreeMd).toHaveBeenCalled();
    expect(storage.writeRoleFile).toHaveBeenCalled();
  });

  it('does nothing and writes nothing when the address is absent', () => {
    const r = scrubMemberFromProject({ teamctxDir: 'x', email: 'nobody@example.com' });
    expect(r.scrubbed).toBe(0);
    expect(r.files).toEqual([]);
    expect(storage.writeConfig).not.toHaveBeenCalled();
    expect(storage.writeTree).not.toHaveBeenCalled();
  });

  it('is a no-op for an empty email', () => {
    expect(scrubMemberFromProject({ teamctxDir: 'x', email: '' })).toEqual({ scrubbed: 0, files: [], opaqueKey: null });
    expect(storage.writeConfig).not.toHaveBeenCalled();
  });
});
