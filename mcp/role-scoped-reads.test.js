import { describe, it, expect, beforeEach } from 'vitest';
import { makeHandlers } from './server.js';
import { runWithSession } from '../src/session-context.js';
import { runWithActor } from '../src/actor.js';
import { __resetMemory } from '../src/oauth/kv.js';

/**
 * What a read returns for each kind of caller (#350).
 *
 * Read-scoping is enforced in one place — `scopeFor` derives the allowed
 * workstreams from the caller's authenticated identity, and every read tool
 * applies it. This file pins the boundary of the two reads a member leans on,
 * `get_context` and `my_brief`, for every role, so the guarantee a stolen read
 * can only expose what its caller was already trusted with cannot regress.
 *
 * It also pins the recorded decision for this issue: `external` is an advisory
 * label, not a gate. An external member reads exactly what their scope says —
 * everything when unscoped, their own part when scoped — the same as anyone.
 */

const MANAGER = { key: 'github:1001', name: 'Mara', login: 'mara', source: 'github' };
const WIDE = { key: 'github:2002', name: 'Wendy', login: 'wendy', source: 'github' };
const SCOPED = { key: 'git:ravi@x.com', name: 'Ravi', email: 'ravi@x.com', source: 'google' };
const EXT_WIDE = { key: 'github:3003', name: 'Erin', login: 'erin', source: 'github' };
const EXT_SCOPED = { key: 'git:dana@x.com', name: 'Dana', email: 'dana@x.com', source: 'google' };
const AGENT_ACTOR = { key: 'agent:n1', name: 'Nightly', source: 'github' };

const ROOT = { __backend: 'github', owner: 'acme', repo: 'ledger' };
const AGENT_ROOT = { ...ROOT, agent: { name: 'Nightly' } };

const wsTree = (id, name, text) => JSON.stringify({
  id, name,
  records: [{ id: `${id}-r`, type: 'decision', text, status: 'active', owner: null, attachedTo: { kind: 'workstream', id }, links: { restsOn: [], bends: null, replaces: null, answers: null }, sourceContributionIds: [] }],
  tasks: [],
});

function session(members = []) {
  const CONFIG = {
    project: 'Ledger', me: 'Mara', managerKey: 'github:1001', autoPush: false, roles: [],
    deployUrl: 'https://teamctx.example',
    workstreams: [
      { id: 'product', number: 1, name: 'Product', parent: null, order: 1 },
      { id: 'engineering', number: 2, name: 'Engineering', parent: null, order: 2 },
    ],
    members,
  };
  const files = new Map([
    ['.teamctx/config.json', { content: JSON.stringify(CONFIG) }],
    ['.teamctx/contributions.jsonl', { content: '' }],
    ['.teamctx/project.json', { content: JSON.stringify({ name: 'Ledger', goal: { text: 'Ship the ledger' }, records: [{ id: 'p1', type: 'decision', text: 'ship it', status: 'active' }], tasks: [] }) }],
    ['.teamctx/workstreams/product.json', { content: wsTree('product', 'Product', 'pricing is usage-based') }],
    ['.teamctx/workstreams/engineering.json', { content: wsTree('engineering', 'Engineering', 'we run on Postgres') }],
  ]);
  return {
    owner: 'acme', repo: 'ledger', ghToken: 't',
    read: p => files.get(p) || null,
    write: (p, c) => files.set(p, { content: String(c) }),
    del: p => files.delete(p),
    listDir: d => { const pre = d.endsWith('/') ? d : `${d}/`; return [...files.keys()].filter(p => p.startsWith(pre) && !p.slice(pre.length).includes('/')).map(p => p.slice(pre.length)).sort(); },
    commit: async () => ({ committed: true }),
    config: () => JSON.parse(files.get('.teamctx/config.json').content),
  };
}

const as = (s, actor, fn, root = ROOT) => runWithSession(s, () => runWithActor(actor, () => fn(makeHandlers(root))));
const json = async (p) => JSON.parse((await p).content[0].text);
const ctxIds = (r) => (r.workstreams || []).map(w => w.id);
const readsEverything = (r) => {
  const ids = ctxIds(r);
  expect(ids).toContain(null);
  expect(ids).toContain('product');
  expect(ids).toContain('engineering');
  expect(ids).toHaveLength(3);
};
const briefIds = (r) => (r.context || []).map(c => c.workstream);

const WIDE_MEMBER = { key: WIDE.key, name: 'Wendy', login: 'wendy' };
const SCOPED_MEMBER = { key: SCOPED.key, name: 'Ravi', email: 'ravi@x.com', workstreams: ['engineering'] };
const EXT_WIDE_MEMBER = { key: EXT_WIDE.key, name: 'Erin', login: 'erin', external: true };
const EXT_SCOPED_MEMBER = { key: EXT_SCOPED.key, name: 'Dana', email: 'dana@x.com', external: true, workstreams: ['engineering'] };
const AGENT_MEMBER = { key: AGENT_ACTOR.key, name: 'Nightly', kind: 'agent', workstreams: ['engineering'] };

beforeEach(() => __resetMemory());

describe('get_context returns only what the caller may see (#350)', () => {
  it('a manager reads the project and every workstream', async () => {
    const r = await as(session(), MANAGER, h => json(h.get_context()));
    readsEverything(r);
    expect(r.scopedTo).toBeUndefined();
  });

  it('a project-wide member reads the project and every workstream', async () => {
    const r = await as(session([WIDE_MEMBER]), WIDE, h => json(h.get_context()));
    readsEverything(r);
    expect(r.scopedTo).toBeUndefined();
  });

  it('a scoped member reads the project tree and their own workstream only', async () => {
    const r = await as(session([SCOPED_MEMBER]), SCOPED, h => json(h.get_context()));
    expect(ctxIds(r)).toEqual([null, 'engineering']);
    expect(ctxIds(r)).not.toContain('product');
    expect(r.scopedTo).toEqual(['engineering']);
  });

  it('an external member with no scope reads everything (external is advisory, not a gate)', async () => {
    const r = await as(session([EXT_WIDE_MEMBER]), EXT_WIDE, h => json(h.get_context()));
    readsEverything(r);
    expect(r.scopedTo).toBeUndefined();
  });

  it('an external member with a scope reads only their part, the same as anyone scoped', async () => {
    const r = await as(session([EXT_SCOPED_MEMBER]), EXT_SCOPED, h => json(h.get_context()));
    expect(ctxIds(r)).toEqual([null, 'engineering']);
    expect(ctxIds(r)).not.toContain('product');
    expect(r.scopedTo).toEqual(['engineering']);
  });

  it('an agent is scoped through the same path as a person', async () => {
    const r = await as(session([AGENT_MEMBER]), AGENT_ACTOR, h => json(h.get_context()), AGENT_ROOT);
    expect(ctxIds(r)).toEqual([null, 'engineering']);
    expect(ctxIds(r)).not.toContain('product');
    expect(r.scopedTo).toEqual(['engineering']);
  });
});

describe('my_brief never reaches a workstream outside the caller\'s scope (#350)', () => {
  it('a scoped member\'s brief carries the project and their own workstream, never a sibling', async () => {
    const r = await as(session([SCOPED_MEMBER]), SCOPED, h => json(h.my_brief()));
    expect(briefIds(r)).not.toContain('product');
    for (const id of briefIds(r)) expect([null, 'engineering']).toContain(id);
    expect(r.where).toEqual(['engineering']);
  });

  it('an external scoped member\'s brief is scoped the same way', async () => {
    const r = await as(session([EXT_SCOPED_MEMBER]), EXT_SCOPED, h => json(h.my_brief()));
    expect(briefIds(r)).not.toContain('product');
    for (const id of briefIds(r)) expect([null, 'engineering']).toContain(id);
    expect(r.where).toEqual(['engineering']);
  });

  it('a project-wide member\'s brief is not pinned to one workstream', async () => {
    const r = await as(session([WIDE_MEMBER]), WIDE, h => json(h.my_brief()));
    // Unscoped: lands on the project default, with no scope narrowing the read.
    expect(r.where).toBeTruthy();
  });
});
