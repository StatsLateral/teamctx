import { readProject, readConfig, writeConfig, withCounters, readTree, writeTree, writeTreeMd, appendContribution, writeRoleFile, writeQueueItem, writeApproved, writeChange, readContributions, listWorkstreamIds, listOutputs } from '../../src/storage.js';
import { changeEntry } from '../../src/changes.js';
import { resolveTarget, isProjectLevel } from '../../src/project-level.js';
import { digestProject } from '../../src/tree-digest.js';
import { touchedBy, applyOps } from '../../src/ops.js';
import { projectIsEmpty } from '../../src/context-gate.js';
import { recompileInheritors, chainFor } from '../../src/recompile.js';
import { updateShared, generateRoleFile, serializeToMd } from '../../src/context.js';
import { commitContext, pushContext } from '../../src/git.js';
import { UnknownWorkstreamError } from './role.core.js';
import { assertManager } from './review.core.js';
import { canApprove, numberQueueItem } from '../../src/review.js';
import { workstreamNumber } from '../../src/numbering.js';
import { needsReview } from '../../src/review-policy.js';
import { recordSources } from '../../src/sources.js';
import { resolveActor } from '../../src/actor.js';
import { resolveActiveWorkstream, resolveDisplayName } from '../../src/prefs.js';
import { announceQueued } from '../../src/slack-notify.js';
import { comparisonRecords, comparisonFingerprint, siblingRecords } from '../../src/contradictions.js';
import { scopeFor, inScope } from '../../src/member-scope.js';

function newContribution({ text, author, authorKey, tagged, source, workstream }) {
  const idPrefix = source === 'mcp' ? 'mcp' : 'c';
  return {
    id: `${idPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: new Date().toISOString(),
    author,
    // Stable identity behind the display name, so the same person contributing
    // from the CLI (git name) and from the hosted server (GitHub name) is not
    // counted as two contributors. Absent on contributions written before this
    // existed — readers fall back to `author`.
    ...(authorKey ? { authorKey } : {}),
    text,
    tagged: tagged || null,
    source: source || 'cli',
    workstream: workstream ?? null,
    status: 'logged',
  };
}

/**
 * Where a contribution came from, as a commit trailer.
 *
 * `git log .teamctx/` is the audit trail — it is what `teamctx stats` will
 * walk, and what someone reads when asking "where did this come from". Only
 * `mcp` was ever named there, so an imported contribution was indistinguishable
 * from a typed one even though the record knew the answer.
 *
 * In the body rather than the subject: a Slack source is
 * `import:slack:C0BPPEJVBV4/p1786543526387459`, and truncating it to fit a
 * subject line would destroy the one property that makes it worth recording —
 * that you can follow it back to the artifact.
 *
 * `cli` is the default and says nothing, because noting it on every commit
 * would be noise.
 */
export function sourceTrailer(source) {
  return !source || source === 'cli' ? '' : `

Source: ${source}`;
}

/**
 * Which of a founding contribution's operations belong in another tree than the
 * one it was sent to, or null: the goal when it was sent to a workstream, and
 * tasks when it was sent to the project and there is exactly one workstream.
 * With several, a task is left out and the reason says to name its part.
 */
function foundingSplit({ operations, targetId, config, teamctxDir }) {
  if (!isProjectLevel(targetId)) {
    const ops = operations.filter(o => o?.type === 'setGoal');
    return ops.length ? { id: resolveTarget(null), ops, before: readTree(resolveTarget(null), teamctxDir) } : null;
  }
  const ids = (config.workstreams || []).map(w => w.id);
  const ops = operations.filter(o => o?.type === 'addTask');
  if (ids.length !== 1 || !ops.length) return null;
  return { id: ids[0], ops, before: readTree(ids[0], teamctxDir) };
}

/** "Add a workstream first" is wrong advice to a project that has some. */
function tasksReason(reason, config) {
  if (!/^a task belongs to a workstream/.test(reason) || !(config.workstreams || []).length) return reason;
  return 'a task belongs to a part of the work, not to the project: send it to the part it is for';
}

function workstreamDisplayName(id, workstream, config) {
  if (isProjectLevel(id)) return config.project || workstream.name || 'project';
  return config.workstreams?.find(w => w.id === id)?.name || workstream.name || config.project;
}

async function commitAndOptionallyPush(config, msg, projectDir) {
  await commitContext(msg, projectDir ? { cwd: projectDir } : undefined);
  if (!config.autoPush) return { pushed: false, pushError: null };
  try { await pushContext(projectDir ? { cwd: projectDir } : undefined); return { pushed: true, pushError: null }; }
  catch (err) { return { pushed: false, pushError: err.message?.split('\n')[0] || err.stderr?.trim() || 'no remote?' }; }
}

export async function contributeCore({
  text, author, workstreamId, decision = false, apply = false,
  source = 'cli', teamctxDir, projectDir,
  // Review whatever the project's policy says. An unattended agent has earned
  // none of the trust `additive` extends to a person adding context.
  reviewRequired = false,
  // Forwarded to the distiller. `import` sets intent:'document' so prose is
  // read for durable context rather than treated as a deliberate update.
  intent, avoid,
  // Called with what the distiller proposed, before any of it is written.
  // Returning false abandons the write; the contribution stays logged either
  // way, exactly as it did when the terminal asked this question itself.
  // It exists so the CLI can show a diff and still share this code path —
  // duplicating the path is what let the terminal drift out of step with the
  // review policy and the project layer without anybody noticing.
  onProposed,
  // What this was drawn from (#168): `[{ connector, title, link, summary }]`,
  // kept as references, never as contents. `sourcesVia` says how they came:
  // through the person's assistant, or through `teamctx import`.
  sources, sourcesVia = 'assistant',
  // The address this server answers on, for the link in a Slack notice (#182).
  // The command line has none and falls back to the project's deployUrl.
  baseUrl = null,
  // False for a bulk import, which says it once for the whole run.
  notify = true,
} = {}) {
  if (!text) throw new Error('contribution text is required');
  const config = readConfig(teamctxDir);
  // An explicit `author` still wins — scripts and imports rely on it. Otherwise
  // the contribution is attributed to whoever is actually calling, not to the
  // `config.me` baked into the repo when someone ran `init`.
  const resolved = await resolveActor({ config, cwd: projectDir });
  const resolvedName = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  const actor = author || resolvedName;
  const authorKey = author ? null : resolved.key;
  // apply=true writes straight to shared context, so it is the manager's alone.
  // Both arguments must come from the resolution, never from `author`: on a
  // project still using the legacy name gate, passing the caller's claimed name
  // here would let `contribute({ apply: true, author: "<manager>" })` walk
  // straight through.
  //
  // Asking for it without being the manager used to throw, and the throw happened
  // before the contribution was logged — so a member whose assistant guessed
  // wrong lost their text and had to write it again. It is dropped instead: the
  // contribution takes the ordinary path, and `applyRefused` on the result says
  // the flag was not honoured, so the assistant can say where it went rather than
  // ask for it a second time. Nothing is granted by asking; `apply` is simply not
  // a thing a member can do.
  // The project holds nothing at all yet — its own tree and every workstream's.
  // The manager's opening message then has nobody else to review it, so it
  // lands without asking: otherwise the project sits empty, refusing members,
  // until the manager approves their own first words. An agent's never does.
  const founding = projectIsEmpty(teamctxDir);
  const mayApply = canApprove(config, { actor: resolved, displayName: resolvedName })
    && (apply || (founding && !reviewRequired));
  const applyRefused = apply && !mayApply;
  // Where the warning about a legacy display-name gate lives — which is worth
  // saying to the one caller who just relied on that gate holding.
  if (mayApply && apply) assertManager(config, { actor: resolved, displayName: resolvedName });
  // `null` is the project itself, which is where a contribution goes when
  // nobody named a workstream — the base everything else inherits from.
  const targetId = resolveTarget(
    workstreamId ?? await resolveActiveWorkstream({ actor: resolved, config, teamctxDir }),
  );
  if (!isProjectLevel(targetId)) {
    const known = new Set([
      ...(config.workstreams || []).map(w => w.id),
      ...listWorkstreamIds(teamctxDir),
    ]);
    if (known.size > 0 && !known.has(targetId)) throw new UnknownWorkstreamError(targetId);
  }

  const workstream = readTree(targetId, teamctxDir);
  const tagged = decision ? 'decision' : null;
  const contribution = newContribution({ text, author: actor, authorKey, tagged, source, workstream: targetId });
  appendContribution(contribution, teamctxDir);

  let comparisons = comparisonRecords({ config, target: targetId, teamctxDir });
  // Records in sibling parts of the work a change here might affect (#266). Read
  // unscoped here; the reviewer's scope filters what actually shows at review.
  const siblings = siblingRecords({ config, target: targetId, teamctxDir });
  let proposal = await updateShared(workstream, contribution, config, { intent, avoid, comparisonRecords: comparisons, siblings, founding: founding && mayApply });
  // An AI call can outlive another contribution. Recheck once against the
  // current comparison set rather than applying a verdict on obsolete context.
  const latestConfig = readConfig(teamctxDir);
  const latestComparisons = comparisonRecords({ config: latestConfig, target: targetId, teamctxDir });
  if (comparisonFingerprint(comparisons) !== comparisonFingerprint(latestComparisons)) {
    comparisons = latestComparisons;
    // The re-check is about contradiction freshness; the first pass's advisory
    // impact is carried in through `impactToCheck` so it re-anchors to the ops
    // this recheck keeps, rather than being kept at the first pass's indices.
    const checked = await updateShared(readTree(targetId, teamctxDir), contribution, latestConfig, { intent, avoid, comparisonRecords: comparisons, siblings, operationsToCheck: proposal.operations, impactToCheck: proposal.impact, founding: founding && mayApply });
    proposal = { ...checked, summary: proposal.summary, dropped: [...(proposal.dropped || []), ...(checked.dropped || [])] };
    if (comparisonFingerprint(comparisons) !== comparisonFingerprint(comparisonRecords({ config: readConfig(teamctxDir), target: targetId, teamctxDir }))) {
      throw new Error('Context changed again during the contradiction check. The contribution was logged; try it again before applying.');
    }
  }
  const { summary, operations, dropped = [], contradictions = [], impact = [] } = proposal;
  // Possible impact is gathered unscoped so the queue item carries all of it for
  // the manager, who filters it by their own scope at review. The contributor's
  // immediate result, though, must respect the contributor's scope: a member
  // scoped out of a sibling part must never have its records named back to them
  // in the tool result (#266). The manager is unscoped, so they still see all.
  const contributorScope = scopeFor(config, resolved, { isManager: canApprove(config, { actor: resolved, displayName: resolvedName }) });
  const visibleImpact = impact.filter(h => inScope(contributorScope, h.record?.workstream));
  // What it was drawn from leaves a trace once it actually reaches the project
  // (queued or applied), written just before that commit, so a contribution
  // that is discarded, changes nothing, or fails a check leaves none. A
  // reference with no summary of its own takes the contribution's.
  const noteSources = () => {
    if (!Array.isArray(sources) || !sources.length) return;
    recordSources(sources, {
      by: { name: actor, key: authorKey || resolved.key || null },
      at: contribution.ts,
      feed: { workstream: targetId, contribution: contribution.id },
      via: sourcesVia,
      summary,
      dir: teamctxDir,
    });
  };
  // Reasons only: what the AI proposed that did not validate, so the caller can
  // say what was left out without the raw operation travelling any further.
  const droppedReasons = dropped.map(d => ({ reason: d.reason }));

  if (!operations || operations.length === 0) {
    return {
      id: contribution.id, workstream: targetId, author: actor, source,
      mode: 'no-op', summary: 'No changes to context tree (contribution logged).',
      operations: [], pushed: false, pushError: null,
      ...(applyRefused ? { applyRefused: true } : {}),
      dropped: droppedReasons,
    };
  }

  // The caller is told what will actually happen, not what usually happens.
  // Under the `additive` policy an add-only contribution is written straight to
  // shared context, and the terminal was asking "submit for manager approval?"
  // before it knew that — so somebody answering yes was told their work had
  // gone to a queue it never entered.
  // Evidence queues the way a contradiction does, whoever sent it and whatever
  // they asked for. What needs checking is the distiller's inference that this
  // note argues against that assumption — and a manager's own `apply` is a
  // request to skip a queue, not a review of that inference.
  const carriesEvidence = operations.some(o => o?.type === 'addEvidence');
  const willQueue = contradictions.length > 0 || carriesEvidence
    || (!mayApply && (reviewRequired || needsReview(config, operations)));
  if (onProposed && (await onProposed({ summary, operations, willQueue, contradictions })) === false) {
    return {
      id: contribution.id, workstream: targetId, author: actor, source,
      mode: 'discarded', summary, operations, pushed: false, pushError: null,
      ...(applyRefused ? { applyRefused: true } : {}),
      dropped: droppedReasons,
    };
  }

  // Two different questions, deliberately kept apart. `mayApply` is a manager
  // asking to bypass review and being allowed to. This asks whether the project
  // requires review of these operations at all — a member whose contribution only
  // adds is not acting as the manager by skipping a queue the project does not
  // want.
  if (willQueue) {
    // Numbered now, under the lock, so two submissions made at once do not take
    // the same number and a number is spoken for from the moment it is queued.
    let queuedNumber = null;
    withCounters(teamctxDir, current => {
      const queued = numberQueueItem({
        operations, tree: readTree(targetId, teamctxDir), nextKey: current.nextKey,
        workstream: targetId, number: workstreamNumber(current, targetId),
      });
      queuedNumber = queued.number;
      if (JSON.stringify(queued.nextKey) !== JSON.stringify(current.nextKey)) writeConfig({ ...current, nextKey: queued.nextKey }, teamctxDir);
      writeQueueItem({
        id: contribution.id, status: 'pending', createdAt: contribution.ts,
        ...(queued.number ? { number: queued.number } : {}),
        author: contribution.author, source, workstream: targetId,
        text: contribution.text, tagged: contribution.tagged, summary, operations,
        ...(contradictions.length ? { contradictions } : {}),
        ...(impact.length ? { siblingImpact: impact } : {}),
        ...(droppedReasons.length ? { dropped: droppedReasons } : {}),
      }, teamctxDir);
    });
    noteSources();
    const { pushed, pushError } = await commitAndOptionallyPush(
      config,
      `queue: ${actor} submission pending approval (${contribution.id})${sourceTrailer(source)}`,
      projectDir,
    );
    // After the commit, so it never announces an item that was not written.
    // Never throws, and a failed post changes nothing about the contribution.
    if (notify) await announceQueued({ id: contribution.id, number: queuedNumber, operations, author: contribution.author, summary }, { baseUrl, config, projectDir, pushed });
    return {
      id: contribution.id, workstream: targetId, author: actor, source,
      mode: 'queued', summary, operations, pushed, pushError,
      ...(queuedNumber ? { number: queuedNumber } : {}),
      ...(visibleImpact.length ? { siblingImpact: visibleImpact } : {}),
      ...(contradictions.length ? { contradictions, ...(apply ? { applyRefused: true } : {}) } : {}),
      // Asked to apply, and evidence kept it in the queue: said the same way as
      // for a contradiction, so the assistant reports "sent for review".
      ...(applyRefused || (carriesEvidence && apply) ? { applyRefused: true } : {}),
      dropped: droppedReasons,
    };
  }

  // The founding contribution is the whole project in one message: its goal and
  // the first tasks together. A goal belongs to the project and a task to a part
  // of the work, so whichever one it was sent to, the other half was dropped —
  // a project started from a workstream had no goal, and one started from the
  // project lost every task. Here the goal goes to the project, and tasks to the
  // project's only part of the work when there is exactly one to put them in.
  const elsewhere = founding && mayApply ? foundingSplit({ operations, targetId, config, teamctxDir }) : null;
  const here = elsewhere ? operations.filter(o => !elsewhere.ops.includes(o)) : operations;

  // Positions, kept for the change entry: what the apply dropped did not happen.
  const notApplied = new Set();
  let elsewhereTree = null;
  // A removeTask that a manager applies directly must honour the same guard as
  // one approved through the queue (#320): a task with saved work is not deleted
  // here either, it is archived. Only the ids a removeTask would take are read.
  const pickedUp = new Set(operations
    .filter(o => o?.type === 'removeTask')
    .map(o => o.id)
    // Fail closed: if a task's outputs can't be read, treat it as worked so the
    // removal is refused rather than letting a delete we can't verify through.
    .filter(id => { try { return listOutputs(id, teamctxDir).length > 0; } catch { return true; } }));
  const updated = withCounters(teamctxDir, current => {
    if (comparisonFingerprint(comparisons) !== comparisonFingerprint(comparisonRecords({ config: current, target: targetId, teamctxDir }))) {
      throw new Error('Context changed after the contradiction check. The contribution was logged; try it again before applying.');
    }
    let nextKey = current.nextKey;
    if (elsewhere) {
      const moved = applyOps(readTree(elsewhere.id, teamctxDir), elsewhere.ops, contribution.id, {
        nextKey, workstreamNumber: workstreamNumber(current, elsewhere.id), pickedUp,
      });
      droppedReasons.push(...moved.dropped.map(d => ({ reason: d.reason })));
      for (const d of moved.dropped) notApplied.add(operations.indexOf(elsewhere.ops[d.index]));
      nextKey = moved.nextKey;
      writeTree(elsewhere.id, moved.tree, teamctxDir);
      elsewhereTree = moved.tree;
    }
    const applied = applyOps(readTree(targetId, teamctxDir), here, contribution.id, {
      nextKey, workstreamNumber: workstreamNumber(current, targetId), pickedUp,
    });
    droppedReasons.push(...applied.dropped.map(d => ({ reason: tasksReason(d.reason, config) })));
    for (const d of applied.dropped) notApplied.add(operations.indexOf(here[d.index]));
    writeConfig({ ...current, nextKey: applied.nextKey }, teamctxDir);
    writeTree(targetId, applied.tree, teamctxDir);
    return applied.tree;
  });
  const contributions = readContributions(teamctxDir);
  // A contribution to the project renders alone; a workstream renders under the
  // project and every part above it. Either way, the parts below inherit the
  // change, and a compiled page does not re-read anything on its own.
  const project = isProjectLevel(targetId) ? null : readProject(teamctxDir);
  const chain = isProjectLevel(targetId) ? [] : chainFor({ config, id: targetId, teamctxDir }).map(w => (w.id === targetId ? { ...updated, name: w.name, number: w.number } : w));
  writeTreeMd(
    targetId,
    serializeToMd(updated, workstreamDisplayName(targetId, updated, config), actor, contributions, { project, chain: isProjectLevel(targetId) ? null : chain }),
    teamctxDir,
  );
  // The founding goal moved to the project: its own page says so too. Moved
  // tasks land in a workstream, which the recompile below rewrites.
  if (elsewhere && isProjectLevel(elsewhere.id)) {
    writeTreeMd(elsewhere.id, serializeToMd(elsewhereTree, workstreamDisplayName(elsewhere.id, elsewhereTree, config), actor, contributions, { project: null, chain: null }), teamctxDir);
  }
  recompileInheritors({ project: project ?? updated, config, contributions, teamctxDir });

  const rolesOnTarget = (config.roles || []).filter(r => resolveTarget(r.workstream) === targetId);
  const rolesRegenerated = [];
  for (const role of rolesOnTarget) {
    const md = await generateRoleFile(updated, role, config.project, config, contributions, { project, chain });
    writeRoleFile(role.slug, md, teamctxDir);
    rolesRegenerated.push(role.slug);
  }

  // Applied without a queue: by the manager, who is the approver, or under the
  // project's review policy, which approved it with nobody deciding (#143).
  writeApproved({
    id: contribution.id, author: actor, source, workstream: targetId,
    approvedBy: mayApply ? { key: resolved.key || null, name: resolvedName } : null,
    ...(mayApply ? {} : { by: 'policy' }),
    approvedAt: new Date().toISOString(),
  }, teamctxDir);

  let changeLogWarning = null;
  try {
    writeChange(changeEntry({
      id: contribution.id, at: new Date().toISOString(), tree: targetId, operations: here.filter(o => !notApplied.has(operations.indexOf(o))),
      before: workstream, after: updated, by: { key: resolved.key || null, name: resolvedName },
    }), teamctxDir);
    if (elsewhere) {
      writeChange(changeEntry({
        id: contribution.id, at: new Date().toISOString(), tree: elsewhere.id, operations: elsewhere.ops.filter(o => !notApplied.has(operations.indexOf(o))),
        before: elsewhere.before, after: elsewhereTree, by: { key: resolved.key || null, name: resolvedName },
      }), teamctxDir);
    }
  } catch (err) {
    changeLogWarning = `The change was applied but its entry could not be written (${err.message}), so work that depends on it may not be flagged.`;
  }

  const note = tagged === 'decision' ? ' [decision]' : '';
  const wsNote = isProjectLevel(targetId) ? '' : ` (${targetId})`;
  noteSources();
  const { pushed, pushError } = await commitAndOptionallyPush(
    config,
    `context: ${actor} contribution${note}${wsNote}${sourceTrailer(source)}`,
    projectDir,
  );

  return {
    id: contribution.id, workstream: targetId, author: actor, source,
    mode: 'applied', summary, operations, rolesRegenerated, pushed, pushError,
    dropped: droppedReasons,
    // Only a task has a number a person can say. A record is found by its
    // wording and by asking, never by a number.
    tasks: [...updated.tasks, ...(elsewhereTree?.tasks || [])]
      .filter(x => (x.sourceContributionIds || []).includes(contribution.id))
      .map(x => ({ id: x.id, key: x.key })),
    // Reachable: a project on `none` requires review of nothing, so a member who
    // asked to bypass a queue that does not exist still gets their wish — just
    // not because they asked.
    ...(applyRefused ? { applyRefused: true } : {}),
    ...(changeLogWarning ? { changeLogWarning } : {}),
    // What this contribution actually put in the tree, read back off the tree
    // it was written to. The operations cannot answer it: an add carries no id
    // until it is applied, and a contribution that also deletes carries only
    // the id of the statement that is now gone.
    touched: touchedBy(updated, contribution.id).filter(id => id !== 'goal'),
    // Only on the founding one. Every contribution after it lands beside
    // context the team already knows, and a digest each time would be noise.
    // A workstream's number is kept in the config, not on its tree.
    // Every part of the work, so "how the work is split" has an answer.
    ...(founding ? { founding: true, digest: digestProject({
      project: isProjectLevel(targetId) ? updated : (elsewhere && isProjectLevel(elsewhere.id) ? elsewhereTree : project),
      workstreams: (config.workstreams || []).map(w => ({
        ...(w.id === targetId ? updated : w.id === elsewhere?.id ? elsewhereTree : readTree(w.id, teamctxDir)),
        name: w.name, number: workstreamNumber(config, w.id),
      })),
    }) } : {}),
  };
}
