import { chainFor, recompileInheritors } from '../../src/recompile.js';
import { flaggedInProject } from '../../src/project-records.js';
import { isActive, ancestorsOf } from '../../src/model.js';
import { changeEntry, changesReaching, lastActivity, changedSummary, labelFor } from '../../src/changes.js';
import { createHash } from 'crypto';
import {
  readProject, readConfig, readTree, listTasks, readTask, writeTask, deleteTask,
  readWorkstream, readContributions,
  writeTaskFile, readTaskFile, taskFilePath, taskFileExists,
  writeOutput, listOutputs, writeOutputFile, writeCheck, readChecks, readOutputFileBytes, listChanges, prepareChanges, writeChange, appendContribution, writeQueueItem, readApprovals, listQueue, listRejected,
  writeTree, writeTreeMd, deleteTaskFile, withCounters,
} from '../../src/storage.js';
import { applyOps } from '../../src/ops.js';
import { assertManager, currentIdentity, ManagerGateError } from './review.core.js';
import { isBrokenGate } from '../../src/manager-repair.js';
import { compileTaskPrompt, serializeToMd } from '../../src/context.js';
import { outputStates, latestRejection } from '../../src/outputs.js';
import { commitContext, pushContext } from '../../src/git.js';
import { resolveActor } from '../../src/actor.js';
import { resolveDisplayName, resolveActiveWorkstream } from '../../src/prefs.js';
import { resolveTarget, isProjectLevel } from '../../src/project-level.js';
import { announceQueued } from '../../src/slack-notify.js';
import { TaskWithoutWorkstreamError } from '../../src/numbering.js';
import { cleanExternal, addExternal, removeExternal } from '../../src/external-links.js';
import { validateFileOutput, FileOutputError, MAX_OUTPUT_FILE_BYTES, extensionOf } from '../../src/file-output.js';
import { extractOutputText, EXTRACTABLE_EXTENSIONS, noTextReason } from '../../src/file-text.js';
import { validateLinkOutput, readVersionKey } from '../../src/link-output.js';
import { recordSources } from '../../src/sources.js';

/**
 * Task operations, with no terminal in them.
 *
 * Split out of cli/commands/task.js so the MCP server can call the same code
 * the CLI does. Everything below returns a plain object and throws a typed
 * error; printing, table formatting and `process.exit` stay in the command
 * layer.
 *
 * The split matters most for `compileTask`. The CLI can end by printing a file
 * path and telling the user to open it. An MCP caller frequently cannot — it is
 * often not on the same machine, and the hosted server has no working copy at
 * all — so the compiled markdown itself is part of the return value.
 */

export class TaskNotFoundError extends Error {
  constructor(message) {
    super(message);
    this.code = 'TASK_NOT_FOUND';
  }
}

export { TaskWithoutWorkstreamError };

export class UnknownTaskWorkstreamError extends Error {
  constructor(id, known) {
    super(`no workstream "${id}"${known.length ? `. Known: ${known.join(', ')}.` : '.'}`);
    this.code = 'UNKNOWN_WORKSTREAM';
    this.workstream = id;
  }
}

export class UnknownRoleError extends Error {
  constructor(slug, known) {
    super(`no role "${slug}"${known.length ? `. Known: ${known.join(', ')}.` : '.'}`);
    this.code = 'UNKNOWN_ROLE';
    this.role = slug;
  }
}

/**
 * Fingerprints the context a prompt was compiled from.
 *
 * `compileTask` skips the AI call when this is unchanged, which is what makes
 * re-running it cheap. The name, goal and records go in, and the other tasks'
 * titles: a task's own status changes constantly and has no bearing on whether
 * the prompt is stale.
 */
function contextHash(tree) {
  const material = JSON.stringify({
    name: tree?.name || '',
    goal: tree?.goal?.text || null,
    records: tree?.records || [],
    tasks: (tree?.tasks || []).map(t => [t.key || null, t.title]),
    // Which records hold today: an exception that has since expired makes the
    // prompt stale even though no file changed.
    active: (tree?.records || []).filter(r => isActive(r)).map(r => r.id),
  });
  return createHash('sha1').update(material).digest('hex').slice(0, 16);
}

export function slugify(title) {
  const base = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!base) throw new Error('title must contain at least one alphanumeric character');
  return `t-${base}`.slice(0, 60);
}

export function uniqueTaskId(base, dir) {
  // An accepted task that was removed keeps its approval and outputs under its
  // id, so a new task must never take that id and inherit them.
  const existing = new Set([
    ...listTasks({}, dir).map(t => t.id),
    ...Object.values(readApprovals(dir) || {}).map(a => a?.forTask).filter(Boolean),
  ]);
  if (!existing.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  throw new Error('could not generate a unique task id');
}

const todayIso = () => new Date().toISOString().slice(0, 10);

async function whoAmI({ config, teamctxDir, projectDir, actor }) {
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  return resolveDisplayName({ actor: resolved, config, teamctxDir });
}

/** Commit, and push if the project is configured to. Never throws on a failed
 *  push — a task recorded locally is not lost, and the caller is told. */
async function commitAndPush(config, message, projectDir) {
  await commitContext(message, projectDir ? { cwd: projectDir } : undefined);
  if (!config.autoPush) return { committed: true, pushed: false };
  try {
    await pushContext(projectDir ? { cwd: projectDir } : undefined);
    return { committed: true, pushed: true };
  } catch (err) {
    return {
      committed: true,
      pushed: false,
      pushError: err.message?.split('\n')[0] || 'push failed',
    };
  }
}

function findTask(idOrPrefix, teamctxDir) {
  try {
    return readTask(idOrPrefix, teamctxDir);
  } catch (err) {
    throw new TaskNotFoundError(err.message);
  }
}

async function resolveTargetWorkstream(config, requested, { teamctxDir, projectDir, actor }) {
  // Every task lives in a workstream: the project's own work is a workstream
  // too, so a project that has not split anything out yet adds one first.
  // `undefined` is "nobody said", which means wherever the caller is working; if
  // that is the project, and there is only one part of the work, it is that part.
  // `null` is somebody saying "the project", which is not a place for a task.
  const known = (config.workstreams || []).map(w => w.id);
  let target = requested;
  if (requested === undefined) {
    const resolved = actor || await resolveActor({ config, cwd: projectDir });
    target = await resolveActiveWorkstream({ actor: resolved, config, teamctxDir });
    if (isProjectLevel(target) && known.length === 1) target = known[0];
  }
  if (isProjectLevel(target)) throw new TaskWithoutWorkstreamError(known);
  if (!known.includes(target)) throw new UnknownTaskWorkstreamError(target, known);
  return target;
}

// ---- reads --------------------------------------------------------------

export class MineAndOwnerError extends Error {
  constructor() {
    // Two ways of asking the same question. Ranking one over the other silently
    // is how a caller ends up trusting an empty list.
    super('pass either mine or owner, not both — they are two ways to ask the same question');
    this.code = 'MINE_AND_OWNER';
  }
}

export function listTasksFiltered({
  status, owner, workstream, all = false, activeWorkstream = null, teamctxDir,
  mine = false, me = null, myKey = null,
} = {}) {
  if (mine && owner) throw new MineAndOwnerError();
  const target = resolveTarget(workstream ?? activeWorkstream);
  // Tasks live in workstreams, never on the project, so "at the project" means
  // every workstream the caller can reach, not an empty list.
  const everywhere = all || isProjectLevel(target);
  const scope = everywhere ? {} : { workstream: target };
  let tasks = listTasks(scope, teamctxDir);
  if (status) tasks = tasks.filter(t => t.status === status);
  if (owner) tasks = tasks.filter(t => t.owner === owner);
  // The key covers a rename and a second surface; the name covers every task
  // that already exists, none of which carries a key.
  if (mine) {
    tasks = tasks.filter(t => (myKey && t.ownerKey === myKey) || (me && t.owner === me));
  }
  if (workstream) tasks = tasks.filter(t => resolveTarget(t.workstream) === resolveTarget(workstream));
  // Matching the CLI: with no explicit status and no --all, open tasks are what
  // "my tasks" means. `all` is how a caller asks for the finished ones too.
  if (!status && !all) tasks = tasks.filter(t => t.status === 'open');
  tasks.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  return {
    tasks,
    scope: everywhere ? 'all workstreams' : `workstream ${target}`,
  };
}

/** Every approval that accepted work for this task; empty when none did. */
const acceptancesOf = (task, teamctxDir) => Object.values(readApprovals(teamctxDir) || {}).filter(a => a?.forTask === task.id);

/**
 * A task whose submitted work a manager accepted is closed: nobody works on it
 * any more, and it cannot be reopened. Anything further is a follow-on task. A
 * manager can still take it out of the plan, with a reason (#202).
 *
 * Read off the approvals, not stored on the task, so a task somebody merely
 * marked done by hand is not locked and can still be reopened.
 */
export function assertNotAccepted(task, teamctxDir) {
  const accepted = acceptancesOf(task, teamctxDir)[0];
  if (!accepted) return;
  const by = accepted.approvedBy?.name ? ` by ${accepted.approvedBy.name}` : '';
  throw new Error(`Task ${task.key || task.id} was accepted${by} and is closed. Add a follow-on task for anything further.`);
}

/**
 * A task that was retired after work was saved on it (#320). It keeps its number
 * and its outputs, but nothing more can be worked on it until it is un-archived.
 */
export class TaskArchivedError extends Error {
  constructor(task) {
    super(`Task ${task.key || task.id} is archived: nothing more can be saved, submitted or compiled on it. Un-archive it first to work on it again.`);
    this.code = 'TASK_ARCHIVED';
  }
}

/**
 * Refuses to delete a task that already has saved work on it (#320): deleting it
 * would throw the outputs and the history that points at it away. Archive keeps
 * them, so the message names it.
 */
export class TaskPickedUpError extends Error {
  constructor(task) {
    super(`Task ${task.key || task.id} has work saved on it and cannot be deleted — its outputs and history would go with it. Archive it instead to retire it while keeping its number and outputs.`);
    this.code = 'TASK_PICKED_UP';
  }
}

/** Throw if the task is archived, so a path that works a task refuses on it. */
export function assertNotArchived(task) {
  if (task?.status === 'archived') throw new TaskArchivedError(task);
}

/**
 * The most that one output may hold. Refused above it, never cut short: a
 * silently shortened draft is worse than one that was not saved.
 */
export const MAX_OUTPUT_CHARS = 50_000;

/**
 * What changed in the context since somebody last worked on this task (or
 * `null`). A task nobody has touched has nothing to go stale. The trees that
 * count are the project, every ancestor and the task's own part.
 */
function changedSinceFor(task, saved, teamctxDir, read = {}) {
  // In progress means not done; a closed task's accepted work is not news.
  if (task.status === 'done') return null;
  const since = lastActivity({ outputs: saved, task });
  if (!since) return null;
  // Compile passes what it already read (`read`), an older superset of these.
  const config = (read.config ??= readConfig(teamctxDir) || {});
  const trees = chainTrees(config, task);
  // Only what is newer, in this chain: decided from the file names, so a long
  // log is not read to answer a short question (#206).
  const entries = read.entries ?? listChanges({ after: since, trees }, teamctxDir);
  const found = changesReaching({ entries, trees, since, taskId: task.id });
  // Plain additions alone are still said, as a count, never as a list.
  if (!found.changes.length && !found.others) return null;
  return changedSummary(found, labelFor(config));
}

/** The trees whose changes reach a task: the project, every ancestor and its own part. */
export function chainTrees(config, task) {
  const ws = resolveTarget(task.workstream);
  return [null, ...(ws ? [...ancestorsOf(config, ws), ws] : [])];
}

/**
 * On the hosted server, fetch the change files `get_task` or compile will read
 * for this task, before they read them (see `prepareChanges`). Compile judges
 * staleness from the compile time, which may be older than the last activity,
 * so it asks from there (`sinceCompiled`).
 */
export async function prepareTaskChanges({ id, teamctxDir, sinceCompiled = false } = {}) {
  let task;
  try { ({ task } = findTask(id, teamctxDir)); } catch { return; }
  if (task.status === 'done') return;
  const since = (sinceCompiled && task.compiledAt) || lastActivity({ outputs: listOutputs(task.id, teamctxDir), task });
  if (!since) return;
  await prepareChanges({ after: since, trees: chainTrees(readConfig(teamctxDir) || {}, task) });
}

/**
 * One task, with what has been produced on it (#197).
 *
 * `outputs` is the latest in full and the earlier ones as a list without their
 * text, so a long history does not grow what an assistant is handed; ask for
 * one by id with `output` to open it. `null` when nothing was saved.
 */
export function getTask({ id, output, teamctxDir, reader } = {}) {
  const { task, workstream } = findTask(id, teamctxDir);
  const saved = withFeedback(withStates(listOutputs(task.id, teamctxDir), teamctxDir), task, reader, teamctxDir);
  const base = {
    ...task,
    workstream,
    promptPath: taskFileExists(task.id, teamctxDir) ? taskFilePath(task.id, teamctxDir) : null,
    changedSince: changedSinceFor(task, saved, teamctxDir),
  };
  if (output) {
    const found = saved.find(o => o.id === output);
    if (!found) throw new Error(`no output "${output}" on task ${task.key || task.id}`);
    return { ...base, outputs: summarise(saved), output: found };
  }
  return { ...base, outputs: summarise(saved) };
}

/**
 * Attach a bounded text excerpt to the file outputs a reader is handed in full
 * (#250), so an assistant can read a docx, xlsx or pdf instead of only its name.
 *
 * Only the outputs that `getTask` returns whole — the one asked for by id and
 * the latest — are enriched; the earlier list stays a lean set of labels, so a
 * long history is not re-parsed. Each file output gains `text` (the excerpt, or
 * null), `textTruncated`, and `textNote` (why there is no text, when there is
 * none). Reads the bytes on demand through the same path as the download route,
 * so it works in both the hosted and the command-line backends.
 */
export async function withExtractedText(result, teamctxDir) {
  if (!result) return result;
  // get_task can hand back the same output as both `output` and `outputs.latest`
  // (asking for the latest by id), so enrich by id once and reuse — never read
  // and parse a multi-MB file twice on one read.
  const done = new Map();
  const enrich = async (o) => {
    if (!o || o.kind !== 'file' || !o.file?.path) return o;
    if (o.id && done.has(o.id)) return done.get(o.id);
    const ext = extensionOf(o.file.name || o.file.path);
    let enriched;
    if (!EXTRACTABLE_EXTENSIONS.includes(ext)) {
      // Said with noTextReason, so a .pptx keeps its download hint rather than
      // the generic line — the extractor is never reached on this path.
      enriched = { ...o, text: null, textTruncated: false, textNote: noTextReason(ext) };
    } else {
      // readOutputFileBytes returns a Buffer (a Uint8Array), which the extractor
      // takes as is — no copy.
      let bytes = null;
      try { bytes = await readOutputFileBytes(result.id, String(o.file.path).split('/').pop(), teamctxDir); } catch { bytes = null; }
      enriched = bytes
        ? { ...o, ...pickText(await extractOutputText(bytes, ext)) }
        : { ...o, text: null, textTruncated: false, textNote: 'the file could not be read' };
    }
    if (o.id) done.set(o.id, enriched);
    return enriched;
  };
  const out = { ...result };
  if (out.output) out.output = await enrich(out.output);
  if (out.outputs?.latest) out.outputs = { ...out.outputs, latest: await enrich(out.outputs.latest) };
  return out;
}

const pickText = ({ text, truncated, note }) => ({ text, textTruncated: truncated, textNote: note });

/**
 * Put the manager's feedback on an output that was sent back, for the people it
 * is for: a manager, whoever wrote the output, and whoever the task is assigned
 * to, whatever the source of the work. `reader` is who is asking ({ keys,
 * isManager }); without one nothing is added, so a caller that cannot say who it
 * is never gets somebody's feedback. An assistant carrying on from an output
 * that was sent back has to see why, or it works from the draft that was turned
 * down.
 */
export function withFeedback(saved, task, reader, teamctxDir) {
  if (!reader || !saved.some(o => o.state === 'working')) return saved;
  const keys = new Set((reader.keys || []).filter(Boolean));
  // By key, or by the roster entry the task's owner name belongs to: a name the
  // caller chose for themselves proves nothing, the roster's keys do.
  const members = (readConfig(teamctxDir)?.members || []);
  const assigned = (!!task.ownerKey && keys.has(task.ownerKey))
    || members.some(m => m?.key && keys.has(m.key) && !!task.owner && m.name === task.owner);
  let rejected = [];
  try { rejected = listRejected(teamctxDir).filter(r => r?.forTask === task.id); } catch { rejected = []; }
  return saved.map(o => {
    if (o.state !== 'working') return o;
    if (!(reader.isManager || assigned || (o.author?.key && keys.has(o.author.key)))) return o;
    const r = latestRejection(rejected, o.id);
    return r ? { ...o, feedback: { reason: r.reason || null, at: r.rejectedAt || null } } : o;
  });
}

function withStates(saved, teamctxDir) {
  if (!saved.length) return saved;
  return outputStates(saved, {
    approvals: readApprovals(teamctxDir),
    waiting: new Set(listQueue(teamctxDir).flatMap(q => (Array.isArray(q.outputs) ? q.outputs : []))),
  });
}

function summarise(saved) {
  if (!saved.length) return null;
  const latest = saved[saved.length - 1];
  return {
    latest,
    earlier: saved.slice(0, -1).map(o => ({ id: o.id, title: o.title, author: o.author, at: o.at, state: o.state })),
  };
}

// ---- writes -------------------------------------------------------------

export async function addTask({
  title, owner, workstream, teamctxDir, projectDir, actor,
} = {}) {
  const config = readConfig(teamctxDir);
  const targetWorkstream = await resolveTargetWorkstream(config, workstream, { teamctxDir, projectDir, actor });
  const me = await whoAmI({ config, teamctxDir, projectDir, actor });

  const resolvedActor = actor || await resolveActor({ config, cwd: projectDir });
  const id = uniqueTaskId(slugify(title), teamctxDir);
  const task = {
    id,
    title: String(title),
    owner: owner || me,
    // Only when the task is the caller's own. A name does not identify a
    // person, so assigning to one records no key rather than a guessed one.
    ...(owner ? {} : { ownerKey: resolvedActor.key }),
    status: 'open',
    workstream: targetWorkstream,
    createdAt: todayIso(),
    // Who put it on the plan, for its history (#143): a task added directly has
    // no contribution behind it to say so.
    addedBy: { key: resolvedActor.key || null, name: me },
    addedAt: new Date().toISOString(),
    doneAt: null,
    compiledAt: null,
  };
  writeTask(task, teamctxDir);
  const changeLogWarning = logDirectChange({
    operation: { type: 'addTask', title: task.title }, tree: targetWorkstream, taskId: id,
    by: { key: resolvedActor.key || null, name: me }, teamctxDir,
  });

  const wsLabel = ` [workstream: ${targetWorkstream}]`;
  const git = await commitAndPush(config, `task: add ${id} by ${me}${wsLabel}`, projectDir);
  return { task, ...(changeLogWarning ? { changeLogWarning } : {}), ...git };
}

/**
 * Log a task added or removed directly (#207). Every prompt in its part and
 * below lists the part's tasks, so work in progress there has moved. Written as
 * the operation a contribution would carry, so it reads as it would on an
 * approval card. A failed write leaves the change in place and says so, as on
 * the applied contribution path.
 */
function logDirectChange({ operation, tree, before, taskId, by, teamctxDir }) {
  try {
    const entry = changeEntry({
      id: `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      at: new Date().toISOString(), tree, operations: [operation], before, after: null, by,
    });
    if (!entry.touched.tasks.includes(taskId)) entry.touched.tasks.push(taskId);
    writeChange(entry, teamctxDir);
    return null;
  } catch (err) {
    return `The task was changed but its change entry could not be written (${err.message}), so work that depends on it may not be flagged.`;
  }
}

// Outputs are ordered by when they were saved, so two saved in the same
// millisecond must not tie: the later one would be "latest" only by luck.
let lastStamp = 0;
function nextStamp() {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
}

/**
 * Save something somebody produced on a task, word for word.
 *
 * Not a change to the project: nothing here is queued or needs approving, the
 * task is not touched, and no one is asked a question. Submitting the work for
 * approval is a separate step. An output is never edited; working on one
 * further saves a new output with `basedOn` pointing back at it.
 */
export async function saveOutput({
  id, body, title, prompt, notes, basedOn, source, teamctxDir, projectDir, actor,
} = {}) {
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  assertNotAccepted(task, teamctxDir);
  assertNotArchived(task);
  const text = typeof body === 'string' ? body : '';
  if (!text.trim()) throw new Error('the output is empty: there is nothing to save');
  if (text.length > MAX_OUTPUT_CHARS) {
    throw new Error(`the output is too long to save (${text.length} characters; the most is ${MAX_OUTPUT_CHARS}). Save it in parts.`);
  }
  const saved = listOutputs(task.id, teamctxDir);
  if (basedOn && !saved.some(o => o.id === basedOn)) {
    throw new Error(`no output "${basedOn}" on task ${task.key || task.id} to build on`);
  }
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const me = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  const firstLine = text.trim().split('\n')[0].trim();
  const stamp = nextStamp();
  const output = {
    id: `o-${stamp.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    task: task.id,
    title: (typeof title === 'string' && title.trim() ? title.trim() : firstLine).slice(0, 120),
    body: text,
    author: { key: resolved?.key || null, name: me },
    source: source || null,
    at: new Date(stamp).toISOString(),
    prompt: typeof prompt === 'string' && prompt.trim() ? prompt : null,
    notes: typeof notes === 'string' && notes.trim() ? notes : null,
    basedOn: basedOn || null,
    state: 'working',
  };
  writeOutput(output, teamctxDir);
  const git = await commitAndPush(config, `output: ${me} saved ${output.id} on ${task.id}`, projectDir);
  return { output, task, ...git };
}

/**
 * Attach a file as a working output (#244).
 *
 * Like {@link saveOutput}, but the deliverable is a file the person uploaded,
 * not text. The bytes are checked (size, allowed type, real type matches the
 * name) and stored in the repository beside the record; the record keeps only
 * the file's name, type, size and hash, never its bytes, so an assistant never
 * carries them. `maxBytes` is the limit for the route the file came in by
 * (10 MB from the command line, less from the hosted page).
 */
export async function saveFileOutput({
  id, bytes, name, title, prompt, notes, basedOn, source,
  maxBytes = MAX_OUTPUT_FILE_BYTES, allowSecrets = false, teamctxDir, projectDir, actor,
} = {}) {
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  assertNotAccepted(task, teamctxDir);
  assertNotArchived(task);
  const saved = listOutputs(task.id, teamctxDir);
  if (basedOn && !saved.some(o => o.id === basedOn)) {
    throw new Error(`no output "${basedOn}" on task ${task.key || task.id} to build on`);
  }
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const me = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  const output = await writeFileOutputRecord({
    task, bytes, name, title, prompt, notes, basedOn, source, maxBytes, allowSecrets, resolved, me, teamctxDir,
  });
  const note = output.secretOverride ? `${output.file.name}, secret-scan override` : output.file.name;
  const git = await commitAndPush(config, `output: ${me} attached ${output.id} (${note}) on ${task.id}`, projectDir);
  return { output, task, ...git };
}

/**
 * Validate one file's bytes, write them and the output record, and return the
 * record — without committing. Shared by the single-file and batch attach so
 * both store a file identically; the caller commits (once, for a batch).
 */
async function writeFileOutputRecord({ task, bytes, name, title, prompt, notes, basedOn, source, maxBytes, allowSecrets = false, resolved, me, teamctxDir }) {
  // `secretsOverridden` is true only when the scan found something and the person
  // chose to attach anyway; it is kept off the stored file metadata and recorded
  // on the output (and in the commit message) instead, so the bypass is visible
  // to a manager or auditor rather than silent. Done here, in the shared writer,
  // so a batch attach scans each of its files exactly as a single attach does.
  const { secretsOverridden, ...file } = await validateFileOutput(bytes, name, { maxBytes, allowSecrets });
  const stamp = nextStamp();
  const outputId = `o-${stamp.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  // The id prefix keeps two uploads of the same name apart on disk.
  const path = writeOutputFile(task.id, `${outputId}-${file.name}`, bytes, teamctxDir);
  const output = {
    id: outputId,
    task: task.id,
    kind: 'file',
    title: (typeof title === 'string' && title.trim() ? title.trim() : file.name).slice(0, 120),
    file: { ...file, path },
    author: { key: resolved?.key || null, name: me },
    source: source || null,
    at: new Date(stamp).toISOString(),
    prompt: typeof prompt === 'string' && prompt.trim() ? prompt : null,
    notes: typeof notes === 'string' && notes.trim() ? notes : null,
    basedOn: basedOn || null,
    ...(secretsOverridden ? { secretOverride: true } : {}),
    state: 'working',
  };
  writeOutput(output, teamctxDir);
  return output;
}

/**
 * Attach several files at once as working outputs, in one commit (#256).
 *
 * One output per file, each stored exactly as {@link saveFileOutput} stores one.
 * A file that fails validation (wrong type, bytes that do not match its name) is
 * skipped and recorded in `skipped` with its reason, never aborting the rest; a
 * real failure (disk, git) still throws. Nothing is committed when every file is
 * skipped. The caller is responsible for the per-run count and total-size caps
 * and for reading the bytes — this stores what it is handed.
 */
export async function saveFileOutputs({
  id, files = [], source, maxBytes = MAX_OUTPUT_FILE_BYTES, allowSecrets = false, teamctxDir, projectDir, actor,
} = {}) {
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  assertNotAccepted(task, teamctxDir);
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const me = await resolveDisplayName({ actor: resolved, config, teamctxDir });

  const outputs = [];
  const skipped = [];
  for (const f of files) {
    try {
      outputs.push(await writeFileOutputRecord({
        task, bytes: f.bytes, name: f.name, title: f.title, notes: f.notes, source, maxBytes, allowSecrets, resolved, me, teamctxDir,
      }));
    } catch (e) {
      if (e instanceof FileOutputError) { skipped.push({ name: f.name, reason: e.message }); continue; }
      throw e;
    }
  }
  if (outputs.length === 0) return { outputs, skipped, task };
  const overrides = outputs.filter(o => o.secretOverride).length;
  const base = outputs.length === 1 ? `${outputs[0].id} (${outputs[0].file.name})` : `${outputs.length} files`;
  const what = overrides ? `${base}, ${overrides} secret-scan override${overrides === 1 ? '' : 's'}` : base;
  const git = await commitAndPush(config, `output: ${me} attached ${what} on ${task.id}`, projectDir);
  return { outputs, skipped, task, ...git };
}

/**
 * Attach a link to a cloud file as a working output (#245).
 *
 * Like {@link saveFileOutput}, but nothing is copied: the deliverable lives in a
 * connected tool (Drive, SharePoint, Dropbox…) and the record keeps only a
 * normalised link, a name and — if the tool gave one — a version marker. No
 * credential is held; a bare sharing link is not stored. The file is recorded
 * as a connected source against the task when the work is submitted (see
 * {@link submitTask}), which is when it has a contribution to hang from.
 */
export async function saveLinkOutput({
  id, connector, url, title, version, prompt, notes, basedOn, source,
  teamctxDir, projectDir, actor, authFor = null,
} = {}) {
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  assertNotAccepted(task, teamctxDir);
  assertNotArchived(task);
  const link = validateLinkOutput({ connector, url, title, version });
  // The connector's own version marker, read now so a later staleness check
  // (#248) has something machine-comparable. Best-effort: absent if it cannot
  // be read, and never a reason to fail the attach. On the hosted server the
  // credential comes from the attacher's connected account (`authFor`); on the
  // command line there is none, and readVersionKey falls back to `.env.local`.
  const picked = authFor ? await authFor({ connector: link.connector }) : null;
  const versionKey = await readVersionKey({
    connector: link.connector, url: link.url, itemId: link.itemId, creds: picked?.creds,
  });
  if (versionKey) link.versionKey = versionKey;
  const saved = listOutputs(task.id, teamctxDir);
  if (basedOn && !saved.some(o => o.id === basedOn)) {
    throw new Error(`no output "${basedOn}" on task ${task.key || task.id} to build on`);
  }
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const me = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  const stamp = nextStamp();
  const output = {
    id: `o-${stamp.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    task: task.id,
    kind: 'link',
    title: (typeof title === 'string' && title.trim() ? title.trim() : link.title).slice(0, 120),
    link,
    author: { key: resolved?.key || null, name: me },
    source: source || null,
    at: new Date(stamp).toISOString(),
    prompt: typeof prompt === 'string' && prompt.trim() ? prompt : null,
    notes: typeof notes === 'string' && notes.trim() ? notes : null,
    basedOn: basedOn || null,
    state: 'working',
  };
  writeOutput(output, teamctxDir);
  const git = await commitAndPush(config, `output: ${me} linked ${output.id} on ${task.id}`, projectDir);
  return { output, task, ...git };
}

/**
 * Check whether the files behind a task's link outputs have changed (#248).
 *
 * For each link output, read the connector's current version marker and compare
 * it to the one that was blessed at acceptance (`approvedVersionKey`), or, before
 * acceptance, to the one recorded when it was attached. The result is written to
 * the per-output check store, which the page renders as a badge.
 *
 * This runs where a connector credential lives — the member's machine — so it is
 * the member (usually whoever attached the file) who refreshes the status, not
 * the manager viewing the page. Honest about reach: an output with no recorded
 * marker, or a file this caller cannot read now, is `unknown` with a reason,
 * never a guessed `unchanged`.
 *
 * Deliberately frugal (#248): an output read within `CHECK_COOLDOWN_MS` is not
 * read again — its last result stands — so a burst of checks cannot hammer the
 * connector; each read is bounded by `CHECK_READ_TIMEOUT_MS` so one slow file
 * cannot hang the whole pass; and a check is written and committed only when its
 * verdict actually moved, so re-checking an unchanged file adds no commit.
 */
const CHECK_COOLDOWN_MS = 5 * 60 * 1000;
const CHECK_READ_TIMEOUT_MS = 10 * 1000;
const CHECK_TIMED_OUT = Symbol('check-read-timed-out');

async function readVersionWithTimeout(read, ms) {
  let timer;
  const timeout = new Promise((res) => { timer = setTimeout(() => res(CHECK_TIMED_OUT), ms); });
  try {
    return await Promise.race([Promise.resolve().then(read).catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// A check's verdict, ignoring the metadata (who ran it, when) that moves every
// time: two with the same of these are the same result and need no new commit.
function sameCheckResult(a, b) {
  return !!a && !!b && a.state === b.state && a.observed === (b.observed ?? null)
    && a.baseline === b.baseline && a.basis === b.basis;
}

export async function checkLinkOutputs({ id, teamctxDir, projectDir, actor, env, readVersion = readVersionKey, authFor = null, now = Date.now(), readTimeoutMs = CHECK_READ_TIMEOUT_MS } = {}) {
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  const links = listOutputs(task.id, teamctxDir).filter(o => o.kind === 'link');
  const approval = acceptancesOf(task, teamctxDir)[0];
  const approvedKeys = approval?.approvedVersionKeys || {};
  const prior = readChecks(task.id, teamctxDir);
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const me = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  const by = { key: resolved?.key || null, name: me };
  const checkedAt = new Date(now).toISOString();

  const checks = [];
  let changed = false;
  for (const o of links) {
    const was = prior[o.id] || null;
    // Rate limit (#248): an output checked within the cooldown is left as it is,
    // its last verdict returned rather than re-read.
    if (was && was.checkedAt && (now - Date.parse(was.checkedAt)) < CHECK_COOLDOWN_MS) {
      checks.push(was);
      continue;
    }
    const link = o.link || {};
    const approvedKey = approvedKeys[o.id] || null;
    const baseline = approvedKey || link.versionKey || null;
    const basis = approvedKey ? 'approved' : (link.versionKey ? 'attached' : null);
    // Which connected account reads the file: on the hosted server the caller's
    // own, or the primary manager's as a fallback (#248); null on the command
    // line, where readVersion falls back to a local `.env.local` credential.
    const picked = authFor ? await authFor({ connector: link.connector }) : null;
    const observed = await readVersionWithTimeout(
      () => readVersion({ connector: link.connector, url: link.url, itemId: link.itemId, env, creds: picked?.creds }),
      readTimeoutMs,
    );
    // Keep a token the connector renewed mid-read, so the next check does not
    // renew it again (#248). Best-effort: a hosted-only hook, absent on the CLI.
    if (picked?.persist) { try { await picked.persist(); } catch { /* not saving only costs a later renewal */ } }

    let state; let reason = null;
    if (!baseline) { state = 'unknown'; reason = 'no version was recorded when this file was attached'; }
    else if (observed === CHECK_TIMED_OUT) { state = 'unknown'; reason = 'the file could not be read in time — the connected account did not answer'; }
    else if (observed == null) { state = 'unknown'; reason = 'the file could not be read now — it needs a connected account that can open it'; }
    else state = observed === baseline ? 'unchanged' : 'changed';

    const check = {
      task: task.id, output: o.id, title: o.title || null, state, basis, baseline,
      observed: observed === CHECK_TIMED_OUT ? null : (observed ?? null), ...(reason ? { reason } : {}),
      // Whose connection answered — own or the project's — so a verdict built on
      // it stays traceable. Null when nothing read it.
      ...(picked?.via ? { via: picked.via } : {}), checkedAt, by,
    };
    // Only persist and commit a check whose verdict moved: re-checking a file
    // that has not changed must not write an identical check nor commit (#248).
    if (sameCheckResult(check, was)) {
      checks.push(was);
    } else {
      writeCheck(check, teamctxDir);
      checks.push(check);
      changed = true;
    }
  }

  let git = { committed: false, pushed: false };
  if (changed) {
    git = await commitAndPush(config, `checks: ${me} checked link output(s) on ${task.id}`, projectDir);
  }
  return { task, checks, ...git };
}

/**
 * Put outputs in front of the manager for approval.
 *
 * Deliberately not `contribute`: nothing here is read by an AI and turned into
 * records. What the manager is asked about is the outputs themselves, and what
 * the line on the queue says is built from their titles, so it cannot claim
 * anything the person did not. The item is for the task, so it waits under the
 * task's own number. Approving it is a separate act (`approveReview`).
 *
 * `outputs` is a list of output ids, `'all'`, or absent for the latest.
 */
export async function submitTask({
  id, outputs, message, source, teamctxDir, projectDir, actor, baseUrl = null,
} = {}) {
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  assertNotAccepted(task, teamctxDir);
  assertNotArchived(task);
  const saved = listOutputs(task.id, teamctxDir);
  if (!saved.length) throw new Error(`nothing saved on task ${task.key || task.id} to submit: save the work as an output first`);
  let chosen;
  if (outputs === 'all') chosen = saved;
  else if (Array.isArray(outputs) && outputs.length) {
    chosen = outputs.map(oid => {
      const found = saved.find(o => o.id === oid);
      if (!found) throw new Error(`no output "${oid}" on task ${task.key || task.id}`);
      return found;
    });
  } else chosen = [saved[saved.length - 1]];
  // The same outputs sent again, say by an assistant retrying, would wait twice
  // under one number, and the copy left after an acceptance could be accepted
  // a second time.
  const sending = chosen.map(o => o.id).sort().join('\n');
  const waiting = listQueue(teamctxDir)
    .find(q => q?.forTask === task.id && (Array.isArray(q.outputs) ? [...q.outputs] : []).sort().join('\n') === sending);
  if (waiting) throw new Error(`that work on task ${task.key || task.id} is already waiting for review (${waiting.id}); there is nothing new to send`);

  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const me = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  const summary = `Submitted: ${chosen.map(o => o.title).join('; ')}`;
  const said = typeof message === 'string' && message.trim() ? message.trim() : null;
  const src = source || 'cli';
  const contribution = {
    id: `${src === 'mcp' ? 'mcp' : 'c'}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: new Date().toISOString(),
    author: me,
    ...(resolved?.key ? { authorKey: resolved.key } : {}),
    text: said || summary,
    tagged: null,
    source: src,
    workstream: task.workstream,
    status: 'logged',
    forTask: task.id,
  };
  appendContribution(contribution, teamctxDir);
  writeQueueItem({
    id: contribution.id, status: 'pending', createdAt: contribution.ts,
    ...(task.key ? { number: task.key } : {}),
    author: me, source: src, workstream: task.workstream,
    text: contribution.text, tagged: null, summary, operations: [],
    forTask: task.id, outputs: chosen.map(o => o.id),
  }, teamctxDir);
  // A submitted link output is recorded as a connected source against the task,
  // so it appears in the Connected sources drawer once the submission is seen —
  // waiting for the manager, then approved. Nothing is fetched; the reference is
  // what the output already holds, and `recordSources` strips any credential in
  // the link again on the way in. #245.
  const linkRefs = chosen
    .filter(o => o.kind === 'link' && o.link)
    .map(o => ({ connector: o.link.connector, link: o.link.url, title: o.link.title, itemId: o.link.itemId, summary: o.notes || '' }));
  if (linkRefs.length) {
    recordSources(linkRefs, {
      by: { name: me, key: resolved?.key || null },
      feed: { workstream: task.workstream, contribution: contribution.id, task: task.id },
      dir: teamctxDir,
    });
  }
  const trailer = src === 'cli' ? '' : `\n\nSource: ${src}`;
  const git = await commitAndPush(config, `queue: ${me} submission for ${task.id} pending approval (${contribution.id})${trailer}`, projectDir);
  // After the commit, like a queued contribution (#182).
  await announceQueued({ id: contribution.id, number: task.key || null, forTask: task.id, author: me, summary }, { baseUrl, config, projectDir, pushed: git.pushed });
  return { id: contribution.id, mode: 'queued', number: task.key || null, outputs: chosen.map(o => o.id), summary, task, ...git };
}

/**
 * The task as it is once marked done or reopened. Pure, and shared with
 * accepting a submission, which closes the task in the same write as the
 * context change so a failure part-way cannot leave one without the other.
 */
export function withStatus(task, status, by, at = new Date().toISOString()) {
  // Archiving and un-archiving share the status trail with done/reopen (#320).
  // Going back to open from an archived task is "unarchived", from a done one
  // "reopened".
  const did = status === 'done' ? 'completed'
    : status === 'archived' ? 'archived'
      : task.status === 'archived' ? 'unarchived' : 'reopened';
  const statusLog = [...(Array.isArray(task.statusLog) ? task.statusLog : []), { did, by, at }];
  // Clear any archived stamp too, so a task is never both done and archived.
  if (status === 'done') return { ...task, status: 'done', doneAt: todayIso(), doneBy: by, archivedAt: null, archivedBy: null, statusLog };
  // Archived keeps its number and outputs; only the state and its stamp change.
  // Clear any done stamp too, so a task is never both done and archived.
  if (status === 'archived') return { ...task, status: 'archived', archivedAt: todayIso(), archivedBy: by, doneAt: null, doneBy: null, statusLog };
  // Open again — clear both the done and the archived stamps so neither lingers.
  return { ...task, status: 'open', doneAt: null, doneBy: null, archivedAt: null, archivedBy: null, statusLog };
}

export async function setTaskStatus({
  id, status, teamctxDir, projectDir, actor,
} = {}) {
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  if (task.status === status) return { task, unchanged: true, committed: false, pushed: false };
  // Reopening or un-archiving an accepted task is refused: accepted work is
  // closed. Archiving is allowed whatever the state.
  if (status === 'open') assertNotAccepted(task, teamctxDir);
  // A retired task is out of the plan until a manager un-archives it, so it must
  // not be quietly completed either — mark it done only after it is back open.
  if (status === 'done') assertNotArchived(task);

  // Who did it and when, appended, so a task completed, reopened and completed
  // again keeps all three for its history (#143). `doneAt` stays a date for
  // everything that already reads it.
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const me = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  const by = { key: resolved?.key || null, name: me };
  const wasArchived = task.status === 'archived';
  // Archiving takes a task out of the plan everyone reads, and un-archiving puts
  // it back; both are a manager's call. Reopen must not be a way around the
  // archive gate either. (Reopening a merely done task stays open to whoever
  // worked it.) The MCP tools gate separately; this covers the CLI path (#320).
  if (status === 'archived' || (status === 'open' && wasArchived)) {
    assertManager(config, { actor: resolved, displayName: me });
  }
  const updated = withStatus(task, status, by);
  writeTask(updated, teamctxDir);

  const verb = status === 'done' ? 'done'
    : status === 'archived' ? 'archive'
      : wasArchived ? 'unarchive' : 'reopen';
  const git = await commitAndPush(config, `task: ${verb} ${task.id} by ${me}`, projectDir);
  return { task: updated, unchanged: false, ...git };
}

export async function assignTask({ id, owner, teamctxDir, projectDir } = {}) {
  if (!owner) throw new Error('an owner is required');
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  // The old owner's key goes with the old owner. A name does not identify a
  // person, so a task assigned by name carries no key (as one added for someone
  // else does), rather than keeping the key of whoever had it before.
  const { ownerKey: _was, ...rest } = task;
  const updated = { ...rest, owner };
  writeTask(updated, teamctxDir);
  const git = await commitAndPush(config, `task: assign ${task.id} to ${owner}`, projectDir);
  return { task: updated, ...git };
}

/**
 * Point a task at its ticket in another tool, or take the pointer away.
 *
 * Not a change to what the team treats as true, so it is not queued: it is
 * metadata on the task, like its owner. Nothing about the ticket is stored but
 * where it is. See src/external-links.js.
 */
export async function linkTask({ id, url, ref, remove = false, teamctxDir, projectDir } = {}) {
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  const current = Array.isArray(task.external) ? task.external : [];
  const external = remove ? removeExternal(current, url) : addExternal(current, cleanExternal({ url, ref }));
  const { external: _was, ...rest } = task;
  const updated = external.length ? { ...rest, external } : rest;
  writeTask(updated, teamctxDir);
  const git = await commitAndPush(config, `task: ${remove ? 'unlink' : 'link'} ${task.id}`, projectDir);
  return { task: updated, ...git };
}

export const MAX_REASON_CHARS = 500;

export async function removeTask({ id, reason, source = 'cli', teamctxDir, projectDir, actor } = {}) {
  const config = readConfig(teamctxDir);
  // Resolve first so a bad id fails before anything is deleted.
  const { task } = findTask(id, teamctxDir);
  const accepted = acceptancesOf(task, teamctxDir);
  if (accepted.length) return removeAcceptedTask({ task, accepted, reason, source, config, teamctxDir, projectDir });
  // Picked up means an output has been saved (#320). Deleting such a task would
  // take its outputs and history with it, so delete is refused and archive is
  // named instead. A task nobody has worked is deleted as before, and its number
  // is never reused.
  if (listOutputs(task.id, teamctxDir).length) throw new TaskPickedUpError(task);
  // Read before it goes, so the entry can name the task by its title.
  const before = readTree(task.workstream, teamctxDir);
  const { id: removedId, workstream } = deleteTask(id, teamctxDir);
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const me = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  const changeLogWarning = logDirectChange({
    operation: { type: 'removeTask', id: removedId }, tree: workstream, before, taskId: removedId,
    by: { key: resolved?.key || null, name: me }, teamctxDir,
  });
  const git = await commitAndPush(config, `task: rm ${removedId} by ${me}`, projectDir);
  return { id: removedId, key: task.key || null, title: task.title, workstream, ...(changeLogWarning ? { changeLogWarning } : {}), ...git };
}

/**
 * Take an accepted task out of the plan (#202). A manager only, with a reason.
 *
 * It leaves the plan, not the history: the outputs, the approval file and the
 * logs stay. Its acceptance record is closed, so the context stops calling it
 * accepted work; anything else recorded when it was accepted stands on its own
 * and is handed back as `stillActive`, for the manager to decide about.
 */
async function removeAcceptedTask({ task, accepted, reason, source, config, teamctxDir, projectDir }) {
  // Gated on who is calling, never on an actor handed in: as with approving,
  // that is a claim, not a credential.
  const { actor: caller, displayName: me } = await currentIdentity(config, teamctxDir, projectDir);
  const label = task.key || task.id;
  try {
    assertManager(config, { actor: caller, displayName: me });
  } catch (err) {
    // A broken gate keeps its own message, which says how to repair it.
    if (!(err instanceof ManagerGateError) || isBrokenGate(config)) throw err;
    const by = accepted[0].approvedBy?.name ? ` by ${accepted[0].approvedBy.name}` : '';
    throw new Error(`Task ${label} was accepted${by} and is closed. Only a manager can remove it; add a follow-on task for anything further.`);
  }
  const why = String(reason ?? '').trim();
  if (!why) throw new Error(`Task ${label} was accepted, so removing it needs a reason: say why it is leaving the plan.`);
  if (why.length > MAX_REASON_CHARS) throw new Error(`The reason is too long (${why.length} characters; at most ${MAX_REASON_CHARS}).`);

  const at = new Date().toISOString();
  const cid = `${source === 'mcp' ? 'mcp' : 'c'}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const wsId = task.workstream;
  // Every acceptance of it: a task can have more than one, and only the first
  // wrote the "accepted" record.
  const ids = new Set(accepted.map(a => a.id));
  const fromAcceptance = (x) => (x?.sourceContributionIds || []).some(id => ids.has(id));
  const createdByAcceptance = (x) => ids.has(x?.createdBy);
  const onTask = (r) => r.attachedTo?.kind === 'task' && r.attachedTo.id === task.id;
  let closed = [];
  let stillActive = [];
  let updated;
  withCounters(teamctxDir, () => {
    const before = readTree(wsId, teamctxDir);
    const acceptance = (before.records || []).filter(r => fromAcceptance(r) && onTask(r) && r.status === 'active');
    const operations = [
      ...acceptance.map(r => ({ type: 'setRecordStatus', id: r.id, status: 'closed' })),
      { type: 'removeTask', id: task.id },
    ];
    const { tree, dropped } = applyOps(before, operations, cid, { at });
    // Nothing is written, and nothing logged, unless all of it happened.
    if (dropped.length) throw new Error(`Task ${label} could not be removed: ${dropped.map(d => d.reason).join('; ')}.`);
    writeTree(wsId, tree, teamctxDir);
    deleteTaskFile(task.id, teamctxDir);
    updated = tree;
    try {
      writeChange(changeEntry({ id: cid, at, tree: wsId, operations, before, after: tree, by: { key: caller?.key || null, name: me } }), teamctxDir);
    } catch { /* the change log is a convenience; the removal itself is done and logged below */ }
    closed = acceptance.map(r => r.id);
    // What the acceptance added that still stands, and anything else still on
    // the task, which is now attached to nothing.
    stillActive = [
      ...(tree.records || []).filter(r => isActive(r) && (createdByAcceptance(r) || onTask(r)))
        .map(r => ({ kind: 'record', id: r.id, type: r.type, text: r.text })),
      ...(tree.tasks || []).filter(t => createdByAcceptance(t) && t.status !== 'done' && t.status !== 'archived')
        .map(t => ({ kind: 'task', id: t.id, key: t.key || null, title: t.title })),
    ];
  });
  rerender(wsId, updated, me, config, teamctxDir);
  // Who took it out and why, beside every other change to the context.
  appendContribution({
    id: cid, ts: at, author: me, ...(caller?.key ? { authorKey: caller.key } : {}),
    text: `Removed accepted task ${label} ("${task.title}"): ${why}`,
    tagged: null, source, workstream: wsId, status: 'applied', removedTask: task.id,
  }, teamctxDir);
  const git = await commitAndPush(config, `task: rm accepted ${task.id} by ${me}: ${why.split(/\r?\n/)[0].slice(0, 120)}`, projectDir);
  return { id: task.id, key: task.key || null, title: task.title, workstream: wsId, accepted: true, reason: why, closed, stillActive, ...git };
}

/**
 * Rewrite the rendered context after a removal, the way approving does, so what
 * `ask` and the assistants read stops showing the task. No role file is
 * regenerated, which would spend an AI call; approving work with nothing picked
 * does not either.
 */
function rerender(wsId, tree, by, config, teamctxDir) {
  const contributions = readContributions(teamctxDir);
  const project = isProjectLevel(wsId) ? null : readProject(teamctxDir);
  const chain = isProjectLevel(wsId) ? null
    : chainFor({ config, id: wsId, teamctxDir }).map(w => (w.id === wsId ? { ...tree, name: w.name, number: w.number } : w));
  const name = isProjectLevel(wsId) ? (config.project || tree.name || 'project')
    : config.workstreams?.find(w => w.id === wsId)?.name || tree.name || config.project;
  writeTreeMd(wsId, serializeToMd(tree, name, by, contributions, { project, chain }), teamctxDir);
  recompileInheritors({ project: project ?? tree, config, contributions, teamctxDir });
}

/**
 * Build the prompt for one task.
 *
 * The only task operation that spends an AI call, and the only one that can be
 * skipped: if the workstream's Whys have not moved since the last compile, the
 * existing prompt is still correct and is returned as-is. `force` overrides
 * that, which is what a caller wants after editing a role.
 *
 * `markdown` is always returned, compiled or cached, because an MCP caller
 * cannot open `promptPath`.
 */
export async function compileTask({
  id, role: roleSlug, force = false, teamctxDir, projectDir, actor, reader,
} = {}) {
  await prepareTaskChanges({ id, teamctxDir, sinceCompiled: true });
  const config = readConfig(teamctxDir);
  const { task } = findTask(id, teamctxDir);
  assertNotArchived(task);
  // A task is always in a workstream, so the project is always the half above it.
  const wsId = task.workstream;
  const workstream = readTree(wsId, teamctxDir);
  const currentHash = contextHash(workstream);
  // The fingerprint covers only the task's own part, so a change in the project
  // or an ancestor would leave a stale prompt looking current. Staleness is
  // judged from the compile time alone: saving an output afterwards must not
  // hide that the prompt predates a change. Any change counts, counted ones
  // too: the prompt is built from all of it, so tiers do not apply here.
  const read = { config: config || {} };
  let staleFlag = null;
  if (task.status !== 'done' && task.compiledAt) {
    const trees = chainTrees(read.config, task);
    read.entries = listChanges({ after: task.compiledAt, trees }, teamctxDir);
    const found = changesReaching({ entries: read.entries, trees, since: task.compiledAt, taskId: task.id });
    if (found.changes.length || found.others) staleFlag = changedSummary(found, labelFor(read.config));
  }
  // An odd task id must not stop a compile, hence the guard on this read only.
  let saved = [];
  try { saved = listOutputs(task.id, teamctxDir); } catch { saved = []; }
  const flag = changedSinceFor(task, saved, teamctxDir, read) || staleFlag;

  // What people have already produced on this task, so whoever carries on starts
  // from it and not from the bare title.
  const outputs = summarise(withFeedback(withStates(saved, teamctxDir), task, reader, teamctxDir));

  if (!force && !staleFlag && taskFileExists(task.id, teamctxDir) && task.compiledFromHash === currentHash) {
    return {
      task,
      outputs,
      role: roleSlug || null,
      markdown: readTaskFile(task.id, teamctxDir),
      promptPath: taskFilePath(task.id, teamctxDir),
      alreadyCompiled: true,
      changedSince: null,
      committed: false,
      pushed: false,
    };
  }

  let role = null;
  if (roleSlug) {
    role = (config.roles || []).find(r => r.slug === roleSlug);
    if (!role) throw new UnknownRoleError(roleSlug, (config.roles || []).map(r => r.slug));
  }

  const contributions = readContributions(teamctxDir);
  // Every part above the task's own, so its prompt carries their rules too.
  const markdown = await compileTaskPrompt({
    task, workstream, role, contributions, config,
    project: readProject(teamctxDir),
    chain: chainFor({ config, id: wsId, teamctxDir }),
    flagged: flaggedInProject(teamctxDir),
  });
  writeTaskFile(task.id, markdown, teamctxDir);

  const updated = { ...task, compiledAt: new Date().toISOString(), compiledFromHash: currentHash };
  writeTask(updated, teamctxDir);

  const me = await whoAmI({ config, teamctxDir, projectDir, actor });
  const roleTag = roleSlug ? ` (role: ${roleSlug})` : '';
  const git = await commitAndPush(config, `task: compile ${task.id} by ${me}${roleTag}`, projectDir);

  return {
    task: updated,
    outputs,
    role: roleSlug || null,
    markdown,
    promptPath: taskFilePath(task.id, teamctxDir),
    alreadyCompiled: false,
    changedSince: flag,
    ...git,
  };
}
