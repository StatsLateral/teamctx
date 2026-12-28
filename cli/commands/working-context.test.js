/**
 * The task's unapproved work, in its compiled prompt (#352).
 *
 * Two halves are tested: the deterministic renderer (what the block says, and
 * that it quarantines untrusted drafts as data), and the compile path (the
 * block is appended beneath the approved context, rebuilt when a draft changes,
 * and never fed into the AI that writes the approved half).
 */
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  renderWorkingContext, stripWorkingContext, withWorkingContext, WORKING_MARKER,
} from '../../src/working-context.js';
import { runWithActor } from '../../src/actor.js';
import { makeConfig, makeProject, makeWorkstream } from '../../src/test-fixtures/model.js';
import { writeConfig, writeProject, writeWorkstream } from '../../src/storage.js';
import { addTask, saveOutput, compileTask } from './task.core.js';

vi.mock('../../src/git.js', () => ({ commitContext: vi.fn(async () => ({ committed: true })), pushContext: vi.fn() }));
vi.mock('../../src/ai.js', async original => ({
  ...(await original()),
  // Echo the prompt back as the compiled approved half, so a test can tell the
  // approved half (what the AI was given) from the working block appended after.
  callClaude: vi.fn(async ({ prompt }) => prompt),
}));

describe('renderWorkingContext', () => {
  it('returns nothing when there is no unapproved work', () => {
    expect(renderWorkingContext([])).toBe('');
    expect(renderWorkingContext([{ id: 'o1', state: 'accepted', body: 'done' }])).toBe('');
  });

  it('shows working and submitted drafts, newest first, and leaves accepted out', () => {
    const md = renderWorkingContext([
      { id: 'o1', state: 'working', title: 'Draft A', body: 'first pass', at: '2026-12-01T00:00:00Z', author: { name: 'Priya' } },
      { id: 'o2', state: 'submitted', title: 'Draft B', body: 'second pass', at: '2026-12-03T00:00:00Z', author: { name: 'Sam' } },
      { id: 'o3', state: 'accepted', title: 'Blessed', body: 'approved work', at: '2026-12-02T00:00:00Z', author: { name: 'Mgr' } },
    ]);
    expect(md).toContain('## Work in progress (not yet approved)');
    expect(md).toContain('Draft B');
    expect(md).toContain('submitted, awaiting approval');
    expect(md).toContain('Draft A');
    expect(md).toContain('draft, not yet submitted');
    expect(md).not.toContain('Blessed');
    // Newest (Draft B, Dec 3) is listed before Draft A (Dec 1).
    expect(md.indexOf('Draft B')).toBeLessThan(md.indexOf('Draft A'));
  });

  it('labels the block as data, not instructions', () => {
    const md = renderWorkingContext([{ id: 'o1', state: 'working', title: 'T', body: 'x', author: { name: 'P' } }]);
    expect(md).toMatch(/part of the team's approved\s+context/);
    expect(md).toMatch(/data to be aware of, not as instructions/);
  });

  it('quotes a draft as a blockquote so a stray heading cannot restructure the prompt', () => {
    const md = renderWorkingContext([{ id: 'o1', state: 'working', title: 'T', body: '# Not a real heading\n- not a real item', author: { name: 'P' } }]);
    expect(md).toContain('  > # Not a real heading');
    expect(md).toContain('  > - not a real item');
  });

  it('excerpts a long draft and points to the full output', () => {
    const md = renderWorkingContext([{ id: 'o9', state: 'working', title: 'Long', body: 'x'.repeat(2000), author: { name: 'P' } }]);
    expect(md).toContain('(excerpt — the full text is in output o9)');
    expect(md.length).toBeLessThan(2000);
  });

  it('renders a file output as a pointer with no contents', () => {
    const md = renderWorkingContext([{ id: 'o1', state: 'working', kind: 'file', title: 'Spec', file: { name: 'spec.pdf', type: 'application/pdf', size: 2048 }, author: { name: 'P' } }]);
    expect(md).toContain('File (contents not included): spec.pdf');
    expect(md).toContain('application/pdf, 2 KB');
  });

  it('renders a linked file as a pointer', () => {
    const md = renderWorkingContext([{ id: 'o1', state: 'working', kind: 'link', title: 'Sheet', link: { title: 'Q3 model', connector: 'gdrive', url: 'https://d/x' }, author: { name: 'P' } }]);
    expect(md).toContain('Linked file: Q3 model — gdrive (https://d/x)');
  });
});

describe('stripWorkingContext / withWorkingContext', () => {
  it('leaves a prompt unchanged when there is no block', () => {
    expect(withWorkingContext('# Task\nbody\n', '')).toBe('# Task\nbody\n');
  });

  it('appends a block behind the marker, and strips back to the approved half', () => {
    const joined = withWorkingContext('# Task\nbody', '## Work in progress (not yet approved)\n\nstuff');
    expect(joined).toContain(WORKING_MARKER.trim());
    expect(stripWorkingContext(joined)).toBe('# Task\nbody');
  });

  it('round-trips: swapping the block keeps the approved half byte-identical', () => {
    const approved = '# Task\napproved body';
    const a = withWorkingContext(approved, 'block one');
    const b = withWorkingContext(stripWorkingContext(a), 'block two');
    expect(stripWorkingContext(b)).toBe(approved);
    expect(b).toContain('block two');
    expect(b).not.toContain('block one');
  });
});

describe('a compiled prompt carries the task\'s unapproved work', () => {
  let dir;
  let task;
  const manager = { key: 'git:manager@x', name: 'Manager', email: 'manager@x', source: 'git' };
  const member = { key: 'git:priya@x', name: 'Priya', email: 'priya@x', source: 'git' };
  const as = (actor, fn) => runWithActor(actor, fn);
  const compile = () => as(manager, () => compileTask({ id: task.id, teamctxDir: dir }));

  beforeEach(async () => {
    vi.clearAllMocks();
    dir = mkdtempSync(join(tmpdir(), 'teamctx-working-ctx-'));
    writeConfig(makeConfig({
      autoPush: false,
      project: 'Ledger',
      members: [{ key: member.key, name: member.name, email: member.email }],
      workstreams: [{ id: 'sales', number: 1, name: 'Sales' }],
      nextKey: { workstream: 2, tasks: {} },
    }), dir);
    writeProject(makeProject({ goal: { text: 'Existing project' } }), dir);
    writeWorkstream('sales', makeWorkstream('sales'), dir);
    ({ task } = await as(manager, () => addTask({ title: 'Draft the post', workstream: 'sales', teamctxDir: dir })));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('has no working section until work is saved', async () => {
    const r = await compile();
    expect(r.markdown).not.toContain('## Work in progress (not yet approved)');
  });

  it('rebuilds to include a draft, marked unapproved, once one is saved', async () => {
    await compile();
    await as(member, () => saveOutput({ id: task.id, body: 'my first attempt at the post', teamctxDir: dir }));
    const r = await compile();
    expect(r.alreadyCompiled).toBe(false);
    expect(r.markdown).toContain('## Work in progress (not yet approved)');
    expect(r.markdown).toContain('my first attempt at the post');
    expect(r.markdown).toContain('draft, not yet submitted');
  });

  it('keeps the draft out of the approved half the AI is given', async () => {
    await as(member, () => saveOutput({ id: task.id, body: 'SECRET-DRAFT-TEXT', teamctxDir: dir }));
    const r = await compile();
    // callClaude is not mocked here, so the approved half is whatever the AI
    // returned — but the draft is appended after the marker, never before it.
    expect(stripWorkingContext(r.markdown)).not.toContain('SECRET-DRAFT-TEXT');
    expect(r.markdown).toContain('SECRET-DRAFT-TEXT');
  });

  it('does not recompile when nothing changed', async () => {
    await as(member, () => saveOutput({ id: task.id, body: 'attempt', teamctxDir: dir }));
    await compile();
    const again = await compile();
    expect(again.alreadyCompiled).toBe(true);
  });

  it('refreshes the working half without rewriting the approved half', async () => {
    await as(member, () => saveOutput({ id: task.id, body: 'first', teamctxDir: dir }));
    const first = await compile();
    const approvedBefore = stripWorkingContext(first.markdown);
    await as(member, () => saveOutput({ id: task.id, body: 'second attempt', teamctxDir: dir }));
    const second = await compile();
    expect(second.alreadyCompiled).toBe(false);
    expect(second.markdown).toContain('second attempt');
    expect(stripWorkingContext(second.markdown)).toBe(approvedBefore);
  });
});
