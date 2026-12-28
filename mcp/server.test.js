import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/storage.js', () => ({
  writeWorkstreamMd: vi.fn(),
  readTree: vi.fn(() => ({ id: 'main', name: 'M', records: [] })),
  writeTree: vi.fn(),
  readTreeMd: vi.fn(() => ''),
  writeTreeMd: vi.fn(),
  readProject: vi.fn(() => ({ name: '', records: [] })),
  getTeamctxDir: vi.fn((root) => `${root}/.teamctx`),
  readConfig: vi.fn(),
  writeConfig: vi.fn(),
  withCounters: vi.fn((dir, write) => write(readConfig(dir))),
  readWorkstream: vi.fn(),
  listWorkstreamIds: vi.fn(() => []),
  readRoleFile: vi.fn(),
  writeRoleFile: vi.fn(),
  appendContribution: vi.fn(),
  readContributions: vi.fn(() => []),
  listQueue: vi.fn(() => []),
  listTasks: vi.fn(() => []),
  listOutputs: vi.fn(() => []),
  readApprovals: vi.fn(() => ({})),
  readQueueItem: vi.fn(),
  deleteQueueItem: vi.fn(),
  writeRejected: vi.fn(),
  writeQueueItem: vi.fn(),
  writeApproved: vi.fn(),
  listSnapshots: vi.fn(() => []),
  readSnapshot: vi.fn(),
  writeSnapshot: vi.fn(),
  resolveSnapshotId: vi.fn((p) => p),
  readCurrentSnapshotPointer: vi.fn(() => null),
  writeCurrentSnapshotPointer: vi.fn(),
}));

vi.mock('../src/context.js', () => ({
  updateShared: vi.fn(),
  generateRoleFile: vi.fn(),
  serializeToMd: vi.fn(() => '# md'),
  answerQuestion: vi.fn(),
}));

vi.mock('../src/git.js', () => ({
  commitContext: vi.fn(),
  pushContext: vi.fn(),
}));

// Identity and preferences are resolved from the environment (git subprocess,
// KV, a local file). Stub them so these stay unit tests.
vi.mock('../src/actor.js', () => ({
  resolveActor: vi.fn(async () => ({ key: 'git:alice@example.com', name: 'alice', login: null, source: 'git' })),
  actorFromGithubUser: vi.fn(),
  actorFromGit: vi.fn(),
  actorFromConfig: vi.fn(),
  runWithActor: vi.fn((seed, fn) => fn()),
  peekActor: vi.fn(() => null),
}));

vi.mock('../src/prefs.js', () => ({
  readPrefs: vi.fn(async () => ({})),
  writePrefs: vi.fn(async (actor, patch) => patch),
  resolveActiveWorkstream: vi.fn(async ({ config }) => config?.activeWorkstream ?? null),
  resolveDisplayName: vi.fn(async ({ actor, config }) => actor?.name || config?.me || 'unknown'),
  resolveIdentity: vi.fn(async ({ actor, config }) => ({
    name: actor?.name || config?.me || 'unknown',
    source: actor?.source || 'config',
  })),
  ensureGitignored: vi.fn(),
}));

import { TOOLS, makeHandlers, buildServer, resolveProjectDir } from './server.js';
import {
  getTeamctxDir,
  readConfig, readWorkstream, writeTree, listWorkstreamIds,
  readTreeMd, writeTreeMd, readProject,
  readRoleFile, writeRoleFile,
  appendContribution, readContributions, readTree,
} from '../src/storage.js';
import { updateShared, generateRoleFile, answerQuestion } from '../src/context.js';
import { commitContext, pushContext } from '../src/git.js';
import { writePrefs } from '../src/prefs.js';
import { makeRecord } from '../src/test-fixtures/model.js';

const baseWs = { id: 'main', name: 'Demo', records: [] };
const baseConfig = { project: 'Demo', me: 'alice', model: 'claude-sonnet-4-6', roles: [], autoPush: false, activeWorkstream: null, workstreams: [{ id: 'main', name: 'Demo' }] };
const ROOT = '/proj';
const TDIR = '/proj/.teamctx';

describe('contradiction reporting and manager replacement', () => {
  const conflict = { operationIndex: 0, proposedText: 'The entry offer is an assessment', record: { id: 'old', type: 'decision', text: 'The entry offer is a pricing audit', workstream: null } };
  const ops = [{ type: 'addRecord', record: { type: 'decision', text: conflict.proposedText } }];
  const tree = { name: 'Demo', records: [makeRecord({ id: 'old', key: 'D-1', text: conflict.record.text })], tasks: [] };
  function seed() {
    readConfig.mockReturnValue({ ...baseConfig, workstreams: [], roles: [], reviewPolicy: 'none' });
    readProject.mockReturnValue(tree);
    readTree.mockReturnValue(tree);
    listWorkstreamIds.mockReturnValue([]);
  }

  it('reports the contradiction and the actual reason direct apply was refused', async () => {
    seed();
    updateShared.mockResolvedValue({ summary: 'Entry offer', operations: ops, contradictions: [conflict], dropped: [] });
    const result = await makeHandlers(ROOT).contribute({ text: conflict.proposedText, apply: true });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.mode).toBe('queued');
    expect(payload.reportBack).toContain('Contradicts');
    expect(payload.reportBack).toContain(conflict.proposedText);
    expect(payload.reportBack).toContain('contradictions require explicit manager review');
    expect(writeTree).not.toHaveBeenCalled();
  });

  it('labels a waiting item a submission, so its number is not read as a task', async () => {
    seed();
    const note = { type: 'addRecord', record: { type: 'decision', text: 'x' } };
    const queued = { id: 'q-notes', workstream: null, number: '2.1', author: 'alice', operations: [note, note] };
    listQueue.mockReturnValue([queued]);
    const handlers = makeHandlers(ROOT);
    const listed = JSON.parse((await handlers.list_pending_reviews()).content[0].text);
    expect(listed.pending[0].label).toBe('submission 2.1');
    expect(TOOLS.find(t => t.name === 'list_pending_reviews').description).toMatch(/never call a submission a task/);
  });

  it('returns conflict metadata on the review list and forwards the manager replacement selection', async () => {
    seed();
    const queued = { id: 'q-conflict', workstream: null, author: 'alice', operations: ops, contradictions: [conflict] };
    listQueue.mockReturnValue([queued]);
    readQueueItem.mockReturnValue(queued);
    const handlers = makeHandlers(ROOT);
    const listed = JSON.parse((await handlers.list_pending_reviews()).content[0].text);
    expect(listed.pending[0].contradictions).toEqual([conflict]);
    await expect(handlers.review_approve({ id: queued.id })).rejects.toThrow(/Contradicts/);
    const result = JSON.parse((await handlers.review_approve({ id: queued.id, replaces: ['old'] })).content[0].text);
    expect(result.operations[0].record.links.replaces).toBe('old');
    expect(writeTree.mock.calls[0][1].records[0].status).toBe('replaced');
    expect(TOOLS.find(t => t.name === 'review_approve').inputSchema.properties.replaces.items.type).toBe('string');
  });
});

beforeEach(() => vi.clearAllMocks());

describe('resolveProjectDir', () => {
  it('prefers --project <path>', () => {
    const r = resolveProjectDir(['mcp', '--project', '/a/b'], {}, '/cwd');
    expect(r).toMatch(/[/\\]a[/\\]b$/);
  });

  it('prefers --project=<path>', () => {
    const r = resolveProjectDir(['mcp', '--project=/x/y'], {}, '/cwd');
    expect(r).toMatch(/[/\\]x[/\\]y$/);
  });

  it('prefers -p as short form', () => {
    const r = resolveProjectDir(['mcp', '-p', '/short/path'], {}, '/cwd');
    expect(r).toMatch(/[/\\]short[/\\]path$/);
  });

  it('falls back to TEAMCTX_PROJECT_DIR when no flag', () => {
    const r = resolveProjectDir(['mcp'], { TEAMCTX_PROJECT_DIR: '/from/env' }, '/cwd');
    expect(r).toMatch(/[/\\]from[/\\]env$/);
  });

  it('flag beats env var', () => {
    const r = resolveProjectDir(['mcp', '--project', '/from/flag'], { TEAMCTX_PROJECT_DIR: '/from/env' }, '/cwd');
    expect(r).toMatch(/[/\\]from[/\\]flag$/);
  });

  it('falls back to cwd when neither flag nor env is set', () => {
    const r = resolveProjectDir(['mcp'], {}, '/the/cwd');
    expect(r).toBe('/the/cwd');
  });
});

describe('TOOLS list', () => {
  it('exposes the read-only tools', () => {
    const names = TOOLS.map(t => t.name);
    for (const n of ['get_context', 'list_workstreams', 'get_workstream', 'get_role_context',
                     'list_roles', 'list_snapshots', 'get_snapshot', 'get_current_snapshot',
                     'list_pending_reviews', 'get_status', 'get_config', 'ask',
                     'suggest_roles', 'list_records', 'get_record', 'get_stats']) {
      expect(names).toContain(n);
    }
  });

  it('exposes the mutating tools including init, role/workstream/review/snapshot/config, contribute + submit_contribution alias', () => {
    const names = TOOLS.map(t => t.name);
    for (const n of ['contribute', 'submit_contribution', 'init',
                     'role_add', 'role_assign',
                     'workstream_add', 'workstream_use',
                     'review_approve', 'review_reject',
                     'snapshot_create', 'snapshot_approve', 'snapshot_reject',
                     'request_upload',
                     'config_set']) {
      expect(names).toContain(n);
    }
  });

  it('every Tier 2 (risky) tool warns in its description', () => {
    // workstream_use is deliberately absent: it now writes only the caller's own
    // preference, touching neither the repo nor anyone else's view.
    const risky = ['init', 'role_add', 'role_assign', 'workstream_add',
                   'review_approve', 'review_reject', 'snapshot_create', 'snapshot_approve',
                   'snapshot_reject', 'config_set'];
    for (const name of risky) {
      const t = TOOLS.find(x => x.name === name);
      expect(t, `tool ${name} missing`).toBeTruthy();
      expect(t.description).toMatch(/RISKY/);
    }
  });

  it('each tool has a name, description, and object inputSchema', () => {
    for (const t of TOOLS) {
      expect(t.name).toBeTruthy();
      expect(t.description).toBeTruthy();
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('every advertised tool has a handler behind it', () => {
    // Advertising a tool with nothing implementing it fails at call time, in
    // someone else's client, with an error the user cannot act on.
    const handlers = makeHandlers(process.cwd());
    for (const t of TOOLS) {
      expect(typeof handlers[t.name], `tool ${t.name} has no handler`).toBe('function');
    }
  });

  it('get_stats is read-only, so it carries no risk warning', () => {
    expect(TOOLS.find(t => t.name === 'get_stats').description).not.toMatch(/RISKY/);
  });
});

describe('buildServer', () => {
  it('returns a Server instance without eagerly resolving the teamctx dir', () => {
    const server = buildServer(ROOT);
    expect(server).toBeTruthy();
    expect(typeof server.connect).toBe('function');
    expect(getTeamctxDir).not.toHaveBeenCalled();
  });
});

describe('get_context', () => {
  it('returns { workstreams: [...] } with a tree for each configured workstream', async () => {
    readConfig.mockReturnValue({ ...baseConfig, workstreams: [{ id: 'main' }, { id: 'tech' }] });
    listWorkstreamIds.mockReturnValue(['main', 'tech']);
    readWorkstream.mockImplementation((id) => ({ id, name: id, records: [] }));

    const handlers = makeHandlers(ROOT);
    const result = await handlers.get_context({});
    const payload = JSON.parse(result.content[0].text);
    // The project tree comes first, as `id: null`, then the workstreams.
    expect(payload.workstreams[0].id).toBe(null);
    expect(payload.workstreams.slice(1).map(w => w.id).sort()).toEqual(['main', 'tech']);
    expect(payload.workstreams[0].tree).toBeTruthy();
  });

  it('returns the project tree alone when there are no workstreams', async () => {
    // The ordinary shape now: a project tree and nothing split out of it.
    readConfig.mockReturnValue({ ...baseConfig, workstreams: [] });
    listWorkstreamIds.mockReturnValue([]);
    readWorkstream.mockReturnValue(baseWs);

    const handlers = makeHandlers(ROOT);
    const result = await handlers.get_context({});
    const payload = JSON.parse(result.content[0].text);
    expect(payload.workstreams).toHaveLength(1);
    expect(payload.workstreams[0].id).toBe(null);
  });
});

describe('list_workstreams', () => {
  it('returns each workstream with id, name, number, isActive, counts and roles', async () => {
    readConfig.mockReturnValue({ ...baseConfig, workstreams: [{ id: 'main', number: 1, name: 'Main' }, { id: 'tech', number: 2, name: 'Tech' }], activeWorkstream: 'main', roles: [{ slug: 'eng', workstream: 'tech' }] });
    listWorkstreamIds.mockReturnValue(['main', 'tech']);
    readWorkstream.mockImplementation((id) => ({ id, name: id, records: [] }));
    const handlers = makeHandlers(ROOT);
    const result = await handlers.list_workstreams({});
    const payload = JSON.parse(result.content[0].text);
    expect(payload.workstreams).toHaveLength(2);
    const tech = payload.workstreams.find(w => w.id === 'tech');
    expect(tech.roles).toEqual(['eng']);
    expect(tech).toMatchObject({ number: '2', recordCount: 0, taskCount: 0 });
    expect(payload.workstreams.find(w => w.id === 'main').isActive).toBe(true);
  });
});

describe('get_workstream', () => {
  it('returns the requested workstream tree', async () => {
    readWorkstream.mockReturnValue({ id: 'tech', name: 'Tech', records: [] });
    const handlers = makeHandlers(ROOT);
    const result = await handlers.get_workstream({ id: 'tech' });
    expect(readWorkstream).toHaveBeenCalledWith('tech', TDIR);
    expect(JSON.parse(result.content[0].text).id).toBe('tech');
  });
});

describe('get_role_context', () => {
  it('reads the role markdown from the resolved teamctx dir', async () => {
    readRoleFile.mockReturnValue('# CPO Context\n\n...');
    const handlers = makeHandlers(ROOT);
    const result = await handlers.get_role_context({ role: 'cpo' });
    expect(readRoleFile).toHaveBeenCalledWith('cpo', TDIR);
    expect(result.content[0].text).toContain('# CPO Context');
  });

  it('names the roles there are when asked for one that is not, not a file path', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [{ slug: 'pm', name: 'PM', workstream: null }] });
    readRoleFile.mockImplementation(() => { throw Object.assign(new Error("ENOENT: no such file, open 'D:\\x\\nope.md'"), { code: 'ENOENT' }); });
    const handlers = makeHandlers(ROOT);
    await expect(handlers.get_role_context({ role: 'nope' })).rejects.toThrow('No role "nope". Available: pm');
    readRoleFile.mockReset();
  });
});

describe('ask', () => {
  it('answers with shared context only when role is omitted', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [] });
    readTreeMd.mockReturnValue('# Shared');
    answerQuestion.mockResolvedValue('The answer.');

    const handlers = makeHandlers(ROOT);
    const result = await handlers.ask({ question: 'What?' });
    expect(readConfig).toHaveBeenCalledWith(TDIR);
    expect(readTreeMd).toHaveBeenCalledWith(null, TDIR);
    expect(answerQuestion).toHaveBeenCalledWith(expect.objectContaining({
      sharedMd: '# Shared', roleMd: '', question: 'What?',
    }));
    expect(result.content[0].text).toBe('The answer.');
  });

  it('reads the project tree when the caller is at project level', async () => {
    // It used to read `main`, which no longer exists — so a project holding
    // everything answered as though it held nothing.
    readConfig.mockReturnValue({ ...baseConfig, roles: [] });
    readTree.mockReturnValue({ name: 'Demo', records: [{ id: 'p1' }] });
    answerQuestion.mockResolvedValue('answer');

    const handlers = makeHandlers(ROOT);
    await handlers.ask({ question: 'q?' });
    expect(readTree).toHaveBeenCalledWith(null, TDIR);
    expect(answerQuestion).toHaveBeenCalledWith(expect.objectContaining({
      workstream: expect.objectContaining({ records: [{ id: 'p1' }] }),
      project: null,
    }));
  });

  it('asked of the whole project, reads every part of the work too', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [], workstreams: [{ id: 'itin', name: 'Itinerary' }] });
    listWorkstreamIds.mockReturnValue(['itin']);
    readWorkstream.mockReturnValue({ id: 'itin', records: [{ id: 'r1' }], tasks: [] });
    answerQuestion.mockResolvedValue('answer');
    await makeHandlers(ROOT).ask({ question: 'q?' });
    expect(answerQuestion).toHaveBeenCalledWith(expect.objectContaining({
      parts: [{ name: 'Itinerary', tree: expect.objectContaining({ id: 'itin' }) }],
    }));
    listWorkstreamIds.mockReturnValue([]);
  });

  it('includes role markdown when role is provided', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [{ slug: 'cpo' }] });
    readTreeMd.mockReturnValue('# Shared');
    readRoleFile.mockReturnValue('# CPO');
    answerQuestion.mockResolvedValue('answer');

    const handlers = makeHandlers(ROOT);
    await handlers.ask({ question: 'q?', role: 'cpo' });
    expect(readRoleFile).toHaveBeenCalledWith('cpo', TDIR);
    expect(answerQuestion).toHaveBeenCalledWith(expect.objectContaining({ roleMd: '# CPO' }));
  });

  it('forwards audit:true and the workstream/contributions provenance inputs', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [], activeWorkstream: 'tech' });
    readTreeMd.mockReturnValue('# Shared');
    readTree.mockReturnValue({ id: 'tech', name: 'Tech', records: [] });
    readContributions.mockReturnValue([{ id: 'c1', author: 'alice' }]);
    answerQuestion.mockResolvedValue('answer');

    const handlers = makeHandlers(ROOT);
    await handlers.ask({ question: 'q?', audit: true });
    expect(readTree).toHaveBeenCalledWith('tech', TDIR);
    expect(answerQuestion).toHaveBeenCalledWith(expect.objectContaining({
      audit: true,
      workstream: expect.objectContaining({ id: 'tech' }),
      contributions: [{ id: 'c1', author: 'alice' }],
    }));
  });

  it('gives a workstream answer the project tree above it', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [], activeWorkstream: 'tech' });
    readTree.mockReturnValue({ id: 'tech', name: 'Tech', records: [] });
    readProject.mockReturnValue({ name: 'Demo', records: [{ id: 'p1' }] });
    answerQuestion.mockResolvedValue('answer');

    const handlers = makeHandlers(ROOT);
    await handlers.ask({ question: 'q?' });
    expect(answerQuestion).toHaveBeenCalledWith(expect.objectContaining({
      project: expect.objectContaining({ records: [{ id: 'p1' }] }),
    }));
  });

  it('defaults audit to false when the arg is omitted', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [] });
    readTreeMd.mockReturnValue('# Shared');
    readWorkstream.mockReturnValue({ id: 'main', name: 'Main', records: [] });
    readContributions.mockReturnValue([]);
    answerQuestion.mockResolvedValue('answer');

    const handlers = makeHandlers(ROOT);
    await handlers.ask({ question: 'q?' });
    expect(answerQuestion).toHaveBeenCalledWith(expect.objectContaining({ audit: false }));
  });

  it('throws a helpful error when the role does not exist', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [{ slug: 'cpo' }] });
    const handlers = makeHandlers(ROOT);
    await expect(handlers.ask({ question: 'q?', role: 'ghost' }))
      .rejects.toThrow(/No role "ghost"/);
  });
});

describe('submit_contribution', () => {
  const twoWsConfig = {
    ...baseConfig,
    workstreams: [{ id: 'main' }, { id: 'tech' }, { id: 'growth' }],
    activeWorkstream: 'main',
    roles: [
      { slug: 'engineer', workstream: 'tech' },
      { slug: 'marketer', workstream: 'growth' },
    ],
  };

  it('defaults to activeWorkstream when no workstream arg is given', async () => {
    readConfig.mockReturnValue({ ...twoWsConfig, activeWorkstream: null });
    readWorkstream.mockReturnValue(baseWs);
    updateShared.mockResolvedValue({
      workstream: { ...baseWs, _applied: true }, summary: 's', operations: [{ type: 'addRecord', record: { type: 'decision', text: 'x' } }],
    });

    const handlers = makeHandlers(ROOT);
    await handlers.submit_contribution({ text: 'note' });
    // Project level: no workstream named, so the project tree is what is read.
    expect(readTree).toHaveBeenCalledWith(null, TDIR);
    expect(writeTree.mock.calls[0][0]).toBe(null);
    expect(writeTreeMd.mock.calls[0][0]).toBe(null);
  });

  it('targets the workstream arg when provided', async () => {
    readConfig.mockReturnValue(twoWsConfig);
    readWorkstream.mockReturnValue({ id: 'tech', name: 'Tech', records: [] });
    updateShared.mockResolvedValue({ workstream: baseWs, summary: 's', operations: [{ type: 'addRecord', record: { type: 'decision', text: 'x' } }] });

    const handlers = makeHandlers(ROOT);
    const result = await handlers.submit_contribution({ text: 'note', workstream: 'tech' });
    expect(readTree).toHaveBeenCalledWith('tech', TDIR);
    expect(writeTree.mock.calls[0][0]).toBe('tech');
    expect(JSON.parse(result.content[0].text).workstream).toBe('tech');
  });

  it('throws a helpful error for an unknown workstream', async () => {
    readConfig.mockReturnValue(twoWsConfig);
    const handlers = makeHandlers(ROOT);
    await expect(handlers.submit_contribution({ text: 't', workstream: 'ghost' }))
      .rejects.toThrow(/no workstream "ghost"/);
    expect(writeTree).not.toHaveBeenCalled();
  });

  it('regenerates only role files bound to the target workstream', async () => {
    readConfig.mockReturnValue(twoWsConfig);
    readWorkstream.mockReturnValue({ id: 'tech', name: 'Tech', records: [] });
    updateShared.mockResolvedValue({ workstream: baseWs, summary: 's', operations: [{ type: 'addRecord', record: { type: 'decision', text: 'x' } }] });
    generateRoleFile.mockResolvedValue('# role md');

    const handlers = makeHandlers(ROOT);
    await handlers.submit_contribution({ text: 't', workstream: 'tech' });
    const regeneratedSlugs = writeRoleFile.mock.calls.map(c => c[0]);
    expect(regeneratedSlugs).toEqual(['engineer']);
    expect(regeneratedSlugs).not.toContain('marketer');
  });

  it('defaults author to config.me but honors an override', async () => {
    readConfig.mockReturnValue({ ...twoWsConfig, activeWorkstream: null });
    readWorkstream.mockReturnValue(baseWs);
    updateShared.mockResolvedValue({ workstream: baseWs, summary: 's', operations: [{ type: 'addRecord', record: { type: 'decision', text: 'x' } }] });

    const handlers = makeHandlers(ROOT);
    await handlers.submit_contribution({ text: 't', author: 'bob' });
    const written = appendContribution.mock.calls[0][0];
    expect(written.author).toBe('bob');
    expect(commitContext).toHaveBeenCalledWith(expect.stringContaining('bob'), { cwd: ROOT });
  });

  it('short-circuits without writing when no operations are proposed', async () => {
    readConfig.mockReturnValue({ ...twoWsConfig, activeWorkstream: null });
    readWorkstream.mockReturnValue(baseWs);
    updateShared.mockResolvedValue({ workstream: baseWs, summary: 's', operations: [] });

    const handlers = makeHandlers(ROOT);
    const result = await handlers.submit_contribution({ text: 't' });
    expect(writeTree).not.toHaveBeenCalled();
    expect(writeTreeMd).not.toHaveBeenCalled();
    expect(commitContext).not.toHaveBeenCalled();
    expect(JSON.parse(result.content[0].text).operations).toEqual([]);
  });

  it('records the workstream on the contribution audit-log entry', async () => {
    readConfig.mockReturnValue(twoWsConfig);
    readWorkstream.mockReturnValue({ id: 'growth', name: 'Growth', records: [] });
    updateShared.mockResolvedValue({ workstream: baseWs, summary: 's', operations: [{ type: 'addRecord', record: { type: 'decision', text: 'x' } }] });

    const handlers = makeHandlers(ROOT);
    await handlers.submit_contribution({ text: 't', workstream: 'growth' });
    const written = appendContribution.mock.calls[0][0];
    expect(written.workstream).toBe('growth');
    expect(written.source).toBe('mcp');
  });

  it('pushes when autoPush is true and swallows push errors', async () => {
    readConfig.mockReturnValue({ ...twoWsConfig, autoPush: true, activeWorkstream: 'main' });
    readWorkstream.mockReturnValue(baseWs);
    updateShared.mockResolvedValue({ workstream: baseWs, summary: 's', operations: [{ type: 'addRecord', record: { type: 'decision', text: 'x' } }] });
    pushContext.mockRejectedValueOnce(new Error('no remote'));

    const handlers = makeHandlers(ROOT);
    const result = await handlers.submit_contribution({ text: 't' });
    expect(pushContext).toHaveBeenCalledWith({ cwd: ROOT });
    expect(result.content[0].text).toContain('summary');
  });
});

import {
  writeConfig, listQueue, readQueueItem, deleteQueueItem, writeRejected, writeQueueItem,
  listSnapshots, readSnapshot, writeSnapshot, resolveSnapshotId,
} from '../src/storage.js';

describe('contribute (new tool)', () => {
  const twoWs = { ...baseConfig, workstreams: [{ id: 'main' }, { id: 'tech' }], activeWorkstream: 'main', roles: [] };

  it('enqueues by default (apply omitted)', async () => {
    readConfig.mockReturnValue(twoWs);
    readWorkstream.mockReturnValue(baseWs);
    updateShared.mockResolvedValue({ workstream: baseWs, summary: 's', operations: [{ type: 'addRecord', record: { type: 'decision', text: 'x' } }] });

    const handlers = makeHandlers(ROOT);
    const result = await handlers.contribute({ text: 'note' });
    expect(writeQueueItem).toHaveBeenCalledTimes(1);
    expect(writeTree).not.toHaveBeenCalled();
    const payload = JSON.parse(result.content[0].text);
    expect(payload.mode).toBe('queued');
    expect(payload.reportBack).toMatch(/queued for manager approval/);
  });

  it('applies immediately when apply:true', async () => {
    readConfig.mockReturnValue(twoWs);
    readWorkstream.mockReturnValue(baseWs);
    updateShared.mockResolvedValue({ workstream: baseWs, summary: 's', operations: [{ type: 'addRecord', record: { type: 'decision', text: 'x' } }] });

    const handlers = makeHandlers(ROOT);
    const result = await handlers.contribute({ text: 'note', apply: true });
    expect(writeQueueItem).not.toHaveBeenCalled();
    expect(writeTree).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result.content[0].text).mode).toBe('applied');
  });

  it('records decision tag on the audit log when decision:true', async () => {
    readConfig.mockReturnValue(twoWs);
    readWorkstream.mockReturnValue(baseWs);
    updateShared.mockResolvedValue({ workstream: baseWs, summary: 's', operations: [{ type: 'addRecord', record: { type: 'decision', text: 'x' } }] });

    const handlers = makeHandlers(ROOT);
    await handlers.contribute({ text: 'we chose X', decision: true });
    expect(appendContribution.mock.calls[0][0].tagged).toBe('decision');
  });
});

describe('review_approve (manager-gated)', () => {
  // The mocked actor is alice, key git:alice@example.com — see the actor mock.
  const gatedToSomeoneElse = { ...baseConfig, managerKey: 'github:9999', me: 'alice', activeWorkstream: 'main', workstreams: [{ id: 'main' }], roles: [] };
  const gatedToCaller = { ...baseConfig, managerKey: 'git:alice@example.com', me: 'alice', activeWorkstream: 'main', workstreams: [{ id: 'main' }], roles: [] };

  it('refuses when the caller is not the pinned manager', async () => {
    readConfig.mockReturnValue(gatedToSomeoneElse);
    const handlers = makeHandlers(ROOT);
    await expect(handlers.review_approve({ id: 'q-1' }))
      .rejects.toThrow(/only the configured manager/);
    expect(readQueueItem).not.toHaveBeenCalled();
  });

  it('cannot be bypassed by claiming to be the manager', async () => {
    // The whole point: `author` is no longer accepted, and even if a client
    // sends it the gate reads the authenticated actor instead.
    readConfig.mockReturnValue(gatedToSomeoneElse);
    const handlers = makeHandlers(ROOT);
    await expect(handlers.review_approve({ id: 'q-1', author: 'the-manager' }))
      .rejects.toThrow(/only the configured manager/);
    expect(readQueueItem).not.toHaveBeenCalled();
  });

  it('proceeds when the caller is the pinned manager', async () => {
    readConfig.mockReturnValue(gatedToCaller);
    readQueueItem.mockReturnValue({ id: 'q-1', workstream: 'main', author: 'alice', operations: [{ type: 'addRecord', record: { type: 'decision', text: 't', attachedTo: { kind: 'project' } } }] });
    readWorkstream.mockReturnValue(baseWs);
    const handlers = makeHandlers(ROOT);
    const result = await handlers.review_approve({ id: 'q-1' });
    expect(writeTree).toHaveBeenCalled();
    expect(deleteQueueItem).toHaveBeenCalled();
    const payload = JSON.parse(result.content[0].text);
    expect(payload.approvedBy).toBe('alice');
    expect(payload.reportBack).toMatch(/approved contribution q-1/);
  });

  it('is un-gated when config.manager is unset (solo mode)', async () => {
    readConfig.mockReturnValue({ ...baseConfig, workstreams: [{ id: 'main' }], roles: [] });
    readQueueItem.mockReturnValue({ id: 'q-2', workstream: 'main', author: 'alice', operations: [{ type: 'addRecord', record: { type: 'decision', text: 't', attachedTo: { kind: 'project' } } }] });
    readWorkstream.mockReturnValue(baseWs);
    const handlers = makeHandlers(ROOT);
    await handlers.review_approve({ id: 'q-2' });
    expect(writeTree).toHaveBeenCalled();
  });
});

describe('snapshot_create + snapshot_approve', () => {
  it('creates and approves through manager gate', async () => {
    // Pinned to someone other than the mocked caller (alice).
    readConfig.mockReturnValue({ ...baseConfig, managerKey: 'github:9999', workstreams: [{ id: 'main' }], roles: [] });
    readWorkstream.mockReturnValue(baseWs);
    listWorkstreamIds.mockReturnValue([]);

    const handlers = makeHandlers(ROOT);
    const create = await handlers.snapshot_create({ message: 'pre-launch' });
    expect(writeSnapshot).toHaveBeenCalledTimes(1);
    const createdPayload = JSON.parse(create.content[0].text);
    // The project tree is always in a snapshot, plus whatever workstreams exist.
    expect(createdPayload.snapshot.workstreams[0].id).toBe(null);
    expect(createdPayload.snapshot.workstreams).toHaveLength(2);
    expect(createdPayload.reportBack).toMatch(/manager must approve/);

    readSnapshot.mockReturnValue({ id: 'snap-1', status: 'pending', workstreams: [{ id: 'main', tree: baseWs }] });
    await expect(handlers.snapshot_approve({ id: 'snap-1' }))
      .rejects.toThrow(/only the configured manager/);
    // Claiming the manager's name does not help either.
    await expect(handlers.snapshot_approve({ id: 'snap-1', author: 'the-manager' }))
      .rejects.toThrow(/only the configured manager/);

    readConfig.mockReturnValue({ ...baseConfig, managerKey: 'git:alice@example.com', workstreams: [{ id: 'main' }], roles: [] });
    await handlers.snapshot_approve({ id: 'snap-1' });
    expect(writeSnapshot).toHaveBeenCalledTimes(2);
  });
});

describe('workstream_use', () => {
  it('stores the choice as a personal preference, not in the shared config', async () => {
    readConfig.mockReturnValue({ ...baseConfig, workstreams: [{ id: 'main' }, { id: 'tech' }], roles: [] });
    const handlers = makeHandlers(ROOT);
    const result = await handlers.workstream_use({ id: 'tech' });
    expect(writePrefs).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'git:alice@example.com' }),
      { activeWorkstream: 'tech' },
      TDIR,
    );
    // The whole point: switching must not write to the file everyone shares.
    expect(writeConfig).not.toHaveBeenCalled();
    expect(JSON.parse(result.content[0].text).reportBack).toMatch(/active workstream is now "tech"/);
  });

  it('rejects unknown workstream ids', async () => {
    readConfig.mockReturnValue({ ...baseConfig, workstreams: [{ id: 'main' }], roles: [] });
    const handlers = makeHandlers(ROOT);
    await expect(handlers.workstream_use({ id: 'ghost' })).rejects.toThrow(/no workstream "ghost"/);
  });
});

describe('config_set', () => {
  it('rejects unknown keys', async () => {
    readConfig.mockReturnValue(baseConfig);
    const handlers = makeHandlers(ROOT);
    await expect(handlers.config_set({ key: 'evil', value: 'x' })).rejects.toThrow(/unknown config key/);
  });

  it('accepts a whitelisted key and reports back', async () => {
    readConfig.mockReturnValue({ ...baseConfig });
    const handlers = makeHandlers(ROOT);
    const result = await handlers.config_set({ key: 'managerEmail', value: 'ada@example.com' });
    expect(writeConfig).toHaveBeenCalledWith(expect.objectContaining({ managerEmail: 'ada@example.com' }), TDIR);
    expect(JSON.parse(result.content[0].text).reportBack).toMatch(/config.managerEmail set to/);
  });

  it('will not write the manager gate', async () => {
    // The gate decides who may approve, so a caller able to write it can grant
    // themselves approval and sign off their own submissions — exactly the
    // trust a member is invited with less of. Pinned at init, not settable
    // afterwards.
    readConfig.mockReturnValue({ ...baseConfig });
    const handlers = makeHandlers(ROOT);
    await expect(handlers.config_set({ key: 'manager', value: 'alice' }))
      .rejects.toThrow(/unknown config key/);
    await expect(handlers.config_set({ key: 'managerKey', value: 'github:2' }))
      .rejects.toThrow(/unknown config key/);
    expect(writeConfig).not.toHaveBeenCalled();
  });
});

describe('get_config redaction', () => {
  it('never returns API keys — only the public config surface', async () => {
    readConfig.mockReturnValue({
      ...baseConfig, ANTHROPIC_API_KEY: 'sk-should-not-appear',
      apiKey: 'sk-neither', roles: [], workstreams: [{ id: 'main' }],
    });
    const handlers = makeHandlers(ROOT);
    const result = await handlers.get_config({});
    expect(result.content[0].text).not.toMatch(/sk-/);
    const payload = JSON.parse(result.content[0].text);
    expect(payload.project).toBe('Demo');
    expect(payload.apiKey).toBeUndefined();
  });
});


describe('config_set — personal keys', () => {
  it('reports a cleared override as cleared, not as a set', async () => {
    // A client that surfaces only reportBack would otherwise tell the user
    // their name was set to the value they just stopped overriding.
    readConfig.mockReturnValue({ ...baseConfig, roles: [] });
    const handlers = makeHandlers(ROOT);
    const r = JSON.parse((await handlers.config_set({ key: 'name', value: '' })).content[0].text);
    expect(r.cleared).toBe(true);
    expect(r.reportBack).toMatch(/override cleared/);
    expect(r.reportBack).not.toMatch(/set to/);
  });

  it('reports a set as a set', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [] });
    const handlers = makeHandlers(ROOT);
    const r = JSON.parse((await handlers.config_set({ key: 'name', value: 'satya' })).content[0].text);
    expect(r.cleared).toBe(false);
    expect(r.reportBack).toMatch(/config\.name set to "satya"/);
  });
});

describe('set_my_name', () => {
  it('sets the trimmed name and reports it, for every project', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [] });
    writePrefs.mockClear();
    const handlers = makeHandlers(ROOT);
    const r = JSON.parse((await handlers.set_my_name({ name: '  Priya  ' })).content[0].text);
    expect(r.cleared).toBe(false);
    // Local path writes the name through prefs (the one clone is the one person).
    expect(writePrefs).toHaveBeenCalledWith(expect.anything(), { name: 'Priya' }, expect.anything());
    expect(r.reportBack).toMatch(/across every project/);
  });

  it('clears the name when given an empty string', async () => {
    readConfig.mockReturnValue({ ...baseConfig, roles: [] });
    writePrefs.mockClear();
    const handlers = makeHandlers(ROOT);
    const r = JSON.parse((await handlers.set_my_name({ name: '' })).content[0].text);
    expect(r.cleared).toBe(true);
    expect(writePrefs).toHaveBeenCalledWith(expect.anything(), { name: null }, expect.anything());
    expect(r.reportBack).toMatch(/cleared/);
  });

  it('is registered and not marked read-only', () => {
    const t = TOOLS.find(x => x.name === 'set_my_name');
    expect(t).toBeTruthy();
    expect(t.annotations.readOnlyHint).toBe(false);
    expect(t.annotations.idempotentHint).toBe(true);
  });
});

describe('task tools', () => {
  const tool = name => TOOLS.find(t => t.name === name);

  it('never says accepting adds nothing to the context, in any tool description', () => {
    for (const t of TOOLS) {
      expect(t.description, t.name).not.toMatch(/adds nothing to the project|nothing is added to the project|nothing was added to the project|writes no record/i);
    }
    expect(tool('task_submit').description).toMatch(/records the acceptance/i);
  });

  it('says what each task change needs', () => {
    expect(tool('review_approve').inputSchema.properties.taskChanges.description).toMatch(/addTask.*follow-on task.*same part/i);
  });

  it('lets a reviewer pass only the facts and task changes the manager picked', () => {
    const props = tool('review_approve').inputSchema.properties;
    expect(props.facts.type).toBe('array');
    expect(props.taskChanges.type).toBe('array');
    expect(tool('review_approve').description).toMatch(/only what the manager picked/i);
    expect(tool('review_approve').description).toMatch(/adds an acceptance record/i);
  });

  it('tells the assistant to show the reach, and to suggest, not decide', () => {
    const d = tool('list_pending_reviews').description;
    expect(d).toMatch(/reachLines/);
    expect(d).toMatch(/suggest/i);
  });

  it('tells the assistant to say what changed before carrying on', () => {
    expect(tool('get_task').description).toMatch(/changedSince/);
    expect(tool('get_task').description).toMatch(/before carrying on/i);
    expect(tool('task_compile').description).toMatch(/changedSince/);
  });

  it('exposes every task command the CLI has', () => {
    // The server describes itself as covering the full CLI. Before this, all
    // eight task commands were missing — including compile, which is the one
    // that turns shared context into something a person can act on.
    const names = TOOLS.map(t => t.name);
    for (const n of ['list_tasks', 'get_task', 'task_add', 'task_done',
                     'task_reopen', 'task_assign', 'task_rm', 'task_compile', 'task_output', 'task_submit']) {
      expect(names, `${n} is missing`).toContain(n);
    }
  });

  it('marks only the destructive and the expensive one as risky', () => {
    // task_rm deletes with no undo; task_compile spends an AI call and
    // overwrites. The other six are field updates on a small JSON file.
    for (const n of ['task_rm', 'task_compile']) {
      expect(tool(n).description, `${n} should be RISKY`).toMatch(/RISKY/);
    }
    for (const n of ['list_tasks', 'get_task', 'task_add', 'task_done',
                     'task_reopen', 'task_assign']) {
      expect(tool(n).description, `${n} should not be RISKY`).not.toMatch(/RISKY/);
    }
  });

  it('tells the caller task_compile returns the prompt, not a path', () => {
    // An MCP caller is usually not on the machine holding the file, and the
    // hosted server has no working copy at all.
    expect(tool('task_compile').description).toMatch(/returns the markdown itself/i);
  });

  it('warns that task_compile is not free and not for loops', () => {
    const d = tool('task_compile').description;
    expect(d).toMatch(/AI call/);
    expect(d).toMatch(/loop/i);
  });

  it('offers add-and-compile as one call, flagged as spending a call', () => {
    const d = tool('task_add').description;
    expect(d).toMatch(/compile:true/);
    expect(d, 'the shorthand must say it costs an AI call').toMatch(/AI call/);
    expect(tool('task_add').inputSchema.properties).toHaveProperty('compile');
    expect(tool('task_add').inputSchema.properties).toHaveProperty('role');
  });

  it('requires only what cannot be defaulted', () => {
    expect(tool('task_add').inputSchema.required).toEqual(['title']);
    expect(tool('task_assign').inputSchema.required).toEqual(['id', 'owner']);
    expect(tool('list_tasks').inputSchema.required).toBeUndefined();
  });

  it('says what list_tasks defaults to, since the default is a judgement call', () => {
    // "What am I working on" and "did we finish X" want different answers, and
    // the model has to know which one it is getting.
    const d = tool('list_tasks').description;
    expect(d).toMatch(/[Dd]efaults to open tasks/);
    expect(d).toMatch(/all:true/);
  });

  it('accepts a unique prefix wherever the CLI does', () => {
    expect(tool('get_task').inputSchema.properties.id.description).toMatch(/prefix/);
  });

  it('tells the caller task_output saves the work verbatim and is not a submission', () => {
    const d = tool('task_output').description;
    expect(d).toMatch(/word for word/i);
    expect(d).toMatch(/not a submission/i);
    expect(d).toMatch(/never describe it/i);
    expect(tool('task_output').inputSchema.required).toEqual(['id', 'body']);
  });

  it('tells write tools to send only what the action needs, not the whole conversation (#348)', () => {
    const contribute = tool('contribute');
    // The big free-text field and the tool itself both carry the guidance.
    expect(contribute.inputSchema.properties.text.description).toMatch(/only what the project needs/i);
    expect(contribute.description).toMatch(/not the whole conversation/i);
    // The author override steers the caller to leave it out — the server knows them.
    expect(contribute.inputSchema.properties.author.description).toMatch(/leave this out|records the signed-in caller/i);

    const output = tool('task_output');
    expect(output.inputSchema.properties.body.description).toMatch(/not the whole conversation/i);
    expect(output.description).toMatch(/only the deliverable/i);
    // The prompt field no longer invites pasting the conversation.
    expect(output.inputSchema.properties.prompt.description).not.toMatch(/what the person asked for/i);
    expect(output.inputSchema.properties.prompt.description).toMatch(/not the conversation/i);
  });

  it('offers task_attach_link for cloud files, for links only and never bytes', () => {
    const t = tool('task_attach_link');
    expect(t, 'task_attach_link is missing').toBeDefined();
    const d = t.description;
    // The two things an assistant must not get wrong: this is for links, and it
    // never carries file bytes — a generated file goes through request_upload
    // (or the CLI/page), not this tool.
    expect(d).toMatch(/link/i);
    expect(d).toMatch(/does not carry file bytes/i);
    expect(d).toMatch(/request_upload/);
    expect(d).toMatch(/teamctx task attach/);
    // And that, like task_output, it only saves.
    expect(d).toMatch(/nothing is queued/i);
    expect(t.inputSchema.required).toEqual(['id', 'url']);
    expect(t.inputSchema.properties).toHaveProperty('version');
    expect(t.inputSchema.properties).toHaveProperty('connector');
  });

  it('does not mark task_attach_link as risky', () => {
    // It is an additive save on a small JSON file, like task_output.
    expect(tool('task_attach_link').description).not.toMatch(/RISKY/);
  });

  it('lets get_task open an earlier output and says to start from the latest', () => {
    expect(tool('get_task').inputSchema.properties.output).toBeDefined();
    expect(tool('get_task').description).toMatch(/start from the latest output/i);
  });

  it('tells the caller task_submit is a request for approval, read by no AI, and not an approval', () => {
    const d = tool('task_submit').description;
    expect(d).toMatch(/not a submission|must have asked/i);
    expect(d).toMatch(/not that it was approved/i);
    expect(d).toMatch(/No AI reads the submission/i);
    expect(tool('task_submit').inputSchema.required).toEqual(['id']);
  });

  it('tells a reviewer to read the outputs, not the summary line', () => {
    expect(tool('list_pending_reviews').description).toMatch(/submittedOutputs/);
    expect(tool('list_pending_reviews').description).toMatch(/Review those, not the summary/i);
  });

  it('tells a reviewer to call these Accept and Feedback for work submitted for a task', () => {
    expect(tool('review_approve').description).toMatch(/Accept/);
    expect(tool('review_approve').description).toMatch(/forTask/);
    expect(tool('review_reject').description).toMatch(/Feedback/);
    expect(tool('review_reject').description).toMatch(/task stays open/);
    expect(tool('review_reject').description).toMatch(/say "feedback", not "rejected"/i);
  });

  it('has a handler for every task tool it advertises', async () => {
    // A tool listed with no handler fails only when someone calls it, which is
    // the worst moment to find out.
    const { makeHandlers } = await import('./server.js');
    const handlers = makeHandlers(process.cwd());
    const taskTools = TOOLS.filter(x => /task/.test(x.name));
    expect(taskTools.length).toBe(14);
    for (const t of taskTools) {
      expect(typeof handlers[t.name], `${t.name} has no handler`).toBe('function');
    }
  });
});
