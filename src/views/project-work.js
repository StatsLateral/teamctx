import { esc } from './theme.js';
import { RECORD_TYPES, today } from '../model.js';
import { contradictionLabel, evidenceLabel } from '../contradictions.js';
import { describeChange } from '../change-labels.js';
import { promptFor, decisionPrompt, outputsBlock, taskPasteEnd, escAttr, whoTouched } from './prompt-for.js';
import { workstreamLocation } from './workstream-location.js';
import { historyStatus, historyLine } from '../task-history.js';
import { queueRef } from '../review.js';

/**
 * What the project page is about: the work, and what is waiting on the manager.
 *
 * One page, no tabs and no filters. The tree on the left says which part of the
 * work to look at (the whole project, or one part and everything inside it); the
 * main column then shows what is waiting, and every part's open tasks under its
 * own heading. Each part is a plain list: a number, what it is, who has it, how
 * many sources sit behind it.
 */

// ---- the tree ---------------------------------------------------------------

/** Every workstream id inside `id`, at any depth, among the parts the reader can see. */
export function insideOf(workstreams, id) {
  const out = [];
  const walk = (parent) => workstreams.filter(w => w.parent === parent).forEach(w => { out.push(w.id); walk(w.id); });
  walk(id);
  return out;
}

/** The ids a selection covers. `null` is the whole project. */
export const covered = (workstreams, selected) => (selected === null
  ? workstreams.map(w => w.id)
  : [selected, ...insideOf(workstreams, selected)]);

const overdue = (r, onDay) => r.status === 'active' && (
  (r.type === 'assumption' && r.reviewBy && r.reviewBy < onDay)
  || (r.type === 'exception' && r.expiresAt && r.expiresAt < onDay));

/**
 * Whether anything at or under a part needs a look: something waiting for the
 * manager, an assumption past its review date, an exception past its end date.
 */
function needsLook({ view, ids, whole, onDay }) {
  const inScope = (ws) => (ws === null ? whole : ids.includes(ws));
  if ((view.pending || []).some(q => inScope(q.workstream ?? null))) return true;
  const trees = [...(whole ? [view.projectTree] : []), ...ids.map(id => view.trees?.[id])];
  return trees.some(t => (t?.records || []).some(r => RECORD_TYPES.includes(r.type) && overdue(r, onDay)));
}

export function treeHtml({ view, selected, base, onDay = today() }) {
  const parts = view.workstreams || [];
  const visible = new Set(parts.map(w => w.id));
  const openIn = (ids) => view.tasks.open.filter(t => ids.includes(t.workstream)).length;
  const href = (id) => (id === null ? base : `${base}?ws=${encodeURIComponent(id)}`);
  const dot = (ids, whole) => (needsLook({ view, ids, whole, onDay }) ? '<span class="dot" title="Something here needs a look"></span>' : '');
  const node = (w) => {
    const ids = covered(parts, w.id);
    const kids = parts.filter(c => c.parent === w.id);
    return `<li><a class="node${w.id === selected ? ' on' : ''}" href="${esc(href(w.id))}" title="${esc(w.name)}"${w.id === selected ? ' aria-current="page"' : ''}>`
      + `<span class="num">${esc(w.number ?? '')}</span><span class="nm">${esc(w.name)}</span>${dot(ids, false)}<span class="cnt">${openIn(ids)}</span></a>`
      + `${kids.length ? `<ul>${kids.map(node).join('')}</ul>` : ''}</li>`;
  };
  // A part whose parent the reader cannot see is a top-level part to them.
  const roots = parts.filter(w => !w.parent || !visible.has(w.parent));
  const all = parts.map(w => w.id);
  return `<ul class="tree"><li><a class="node root${selected === null ? ' on' : ''}" href="${esc(href(null))}"${selected === null ? ' aria-current="page"' : ''}>`
    + `<span class="nm">Overall Project</span>${dot(all, true)}<span class="cnt">${openIn(all)}</span></a>`
    + `${roots.length ? `<ul>${roots.map(node).join('')}</ul>` : ''}</li></ul>`;
}

// ---- the context icon -------------------------------------------------------

/** A small side-panel glyph: the icon that opens a drawer on a level of the project. */
export const PANEL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>';
export const ctxButton = (panel, label) => `<button type="button" class="ctx-open" data-panel="${esc(panel)}" aria-label="${esc(label)}" title="${esc(label)}">${PANEL_ICON}</button>`;

// ---- people -----------------------------------------------------------------

/** A person or an agent, so an agent is visibly one wherever it appears. */
export const whoChip = (name, agents) => {
  if (!name) return '<span class="chip none">Unassigned</span>';
  const agent = (agents || []).some(a => a.name === name);
  return `<span class="chip${agent ? ' agent' : ''}">${agent ? '🤖' : '👤'} ${esc(name)}</span>`;
};

/**
 * A task's history as the drawer shows it (#143): the status line, then one
 * line per event — the date (exact time in the tooltip), who, and what
 * happened. Plain data; the page writes it as text.
 *
 * Nobody named means one of two things, said differently: a name this reader
 * may not see is "someone"; a fact recorded without anybody behind it (added
 * before approvals were kept, let in by the review policy) names nobody at all.
 */
export function historyData(h, agents) {
  if (!h) return null;
  const agentNames = new Set((agents || []).map(a => a.name));
  const silent = (e) => e.byPolicy || e.unrecorded;
  return {
    status: historyStatus(h),
    lines: h.events.map(e => ({
      date: e.at ? String(e.at).slice(0, 10) : '',
      at: e.at || '',
      who: e.by || (silent(e) ? null : 'someone'),
      agent: Boolean(e.by && agentNames.has(e.by)),
      text: historyLine(e),
      ...(e.waiting ? { waiting: true } : {}),
    })),
  };
}

// ---- tasks ------------------------------------------------------------------

/**
 * What the drawer needs of a task's working outputs: each one whole, since the
 * drawer is where it is read. Built field by field, so nothing else on an
 * output reaches the page.
 */
function workData(outputs) {
  return (Array.isArray(outputs) ? outputs : []).map(o => ({
    id: o.id, title: o.title || '', kind: o.kind || 'text', body: o.body || '',
    file: o.file || null, link: o.link || null, check: o.check || null, notes: o.notes || null, prompt: o.prompt || null,
    basedOn: o.basedOn || null, diff: o.diff || null, at: o.at || null, state: o.state, author: o.author || 'someone', mine: Boolean(o.mine),
    turnedDown: o.turnedDown ? { reason: o.turnedDown.reason || null, at: o.turnedDown.at || null } : null,
  }));
}

const clip = (node) => {
  const n = (node.sourceContributionIds || []).length;
  return n ? `<span class="clip" title="${n} linked source${n === 1 ? '' : 's'}">📎 ${n}</span>` : '<span class="clip"></span>';
};

/** The project page's own path, which the attach and download routes hang off. */
function projectBase(view) {
  return `/project/${encodeURIComponent(view.owner)}/${encodeURIComponent(view.repo)}`;
}

/**
 * The same outputs with a download URL on each file one (#247), so the drawer
 * can offer a link without building a URL itself. The route checks scope again
 * on its own; this only points at it.
 */
function withDownloads(outputs, base, taskId) {
  return (Array.isArray(outputs) ? outputs : []).map(o => (o.kind === 'file' && o.file
    ? { ...o, dl: `${base}/task/${encodeURIComponent(taskId)}/file/${encodeURIComponent(o.id)}` }
    : o));
}

function taskRow({ t, view, origin, marked }) {
  const where = workstreamLocation(view.workstreams, t.workstream, view.project);
  const prompt = promptFor({
    node: { ...t, text: t.title }, tier: 'task', where, isProject: false, owner: view.owner, repo: view.repo, parent: null, pending: false,
    link: origin ? `${origin}/project/${view.owner}/${view.repo}?${new URLSearchParams({ ws: t.workstream, item: t.id })}` : null,
  });
  // A task added directly has no contribution behind it; its history knows who
  // added it, already filtered for this reader.
  const addedBy = (t.history?.events || []).find(e => e.did === 'added' && e.by)?.by;
  const who = whoTouched(t, view.contributions || {});
  if (!who.length && addedBy) who.push(addedBy);
  // One mapping, used for both the drawer's data and the paste block, with a
  // download URL on each file output and the task's own attach action.
  const base = projectBase(view);
  const work = withDownloads(workData(t.outputs), base, t.id);
  const attach = `${base}/task/${encodeURIComponent(t.id)}/attach`;
  // Archived reads like done here — dimmed and out of the way — but it is its
  // own state, labelled, and it blocks attaching a file (#320).
  const stateClass = t.status === 'done' ? ' done' : t.status === 'archived' ? ' archived' : '';
  const stateData = t.status === 'done' ? 'data-done="1" ' : t.status === 'archived' ? 'data-archived="1" ' : '';
  const archivedTag = t.status === 'archived' ? '<span class="tarchived">archived</span>' : '';
  return `<button type="button" class="item trow${marked ? ' marked' : ''}${stateClass}" id="t-${esc(t.id)}"
  data-text="${esc(t.title)}" data-kind="${esc(`Task${t.key ? ` ${t.key}` : ''}`)}" data-summary="" data-who="${esc(who.join(', '))}"
  data-review="" data-ws="${esc(t.workstream || '')}" data-ask="${escAttr(prompt.split('\n\n')[0])}" data-prompt="${escAttr(prompt)}" data-paste-extra="${escAttr(outputsBlock(work))}" data-paste-end="${escAttr(taskPasteEnd(Boolean(outputsBlock(work))))}"
  data-attach="${esc(attach)}" ${stateData}data-work="${esc(JSON.stringify(work))}" data-changed="${esc(JSON.stringify(t.changedSince || null))}" data-history="${esc(JSON.stringify(historyData(t.history, view.agents)))}">
  <span class="num">${esc(t.key || '—')}</span><span class="ttl" title="${esc(t.title)}">${archivedTag}${esc(t.title)}</span>
  <span class="own">${whoChip(t.owner, view.agents)}</span>${clip(t)}</button>`;
}

// ---- what is waiting --------------------------------------------------------

export { describeChange };

/** What an approver should look at against what is already approved. */
function checksOf(q) {
  // Somebody else's file: a field that is not a list is treated as empty, never a crash.
  const list = (x) => (Array.isArray(x) ? x : []);
  return [
    ...list(q.contradictions).map(contradictionLabel),
    ...list(q.operations).filter(o => o?.type === 'addEvidence').map(evidenceLabel),
    ...list(q.impact).map(({ text, records } = {}) => (list(records).length
      ? `${records.length} thing${records.length === 1 ? '' : 's'} rest${records.length === 1 ? 's' : ''} on '${text}': ${records.map(r => r.text).join('; ')}`
      : `Nothing on record rests on '${text}'`)),
  ];
}

const EYE = '<svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>';
const REVIEW = '<svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="2.5" width="10" height="11.5" rx="1.6"/><path d="M6 2.5V2h4v.5M5.8 8.4l1.6 1.6 3-3.2"/></svg>';

/** How a proposal arrived, as a person would say it. */
const VIA = { mcp: 'through an assistant', cli: 'from the command line', web: 'on the web' };

function waitingItem({ q, view, origin, marked }) {
  const tree = q.workstream ? view.trees?.[q.workstream] : view.projectTree;
  const where = q.workstream ? workstreamLocation(view.workstreams, q.workstream, view.project) : (view.project || 'Overall project');
  const ref = q.number || null;
  const checks = checksOf(q);
  // Accepting work submitted for a task marks the task done and records the
  // acceptance in the context. The work itself is shown beside, in full.
  const outputs = q.forTask && Array.isArray(q.submittedOutputs)
    ? withDownloads(q.submittedOutputs.map(o => ({
      id: o.id || null, title: o.title || '', kind: o.kind || 'text', body: o.body || '',
      file: o.file || null, link: o.link || null, check: o.check || null, diff: o.diff || null, notes: o.notes || null, prompt: o.prompt || null,
    })), projectBase(view), q.forTask)
    : [];
  const changes = q.forTask
    ? [q.taskAlreadyDone
      // The task was marked done by hand while this waited; marking done did not
      // decide it, so it belongs here. Say the task stays done either way (#375).
      ? 'This task was already marked done by hand, so this submission waiting here is expected, not stale. Accepting records the acceptance in the context; feedback sends the work back. The task stays done either way.'
      : 'Accepting it marks the task done and closes it, and records the acceptance in the context. Feedback instead leaves the task open.']
    : (Array.isArray(q.operations) ? q.operations : []).map(op => describeChange(op, tree)).filter(Boolean);
  const title = q.summary || changes[0] || '(no summary)';
  // Deciding happens in the assistant, so what the drawer hands over is a
  // request to show this item and ask, not a question about it.
  const prompt = decisionPrompt({
    ref, id: q.id, title, owner: view.owner, repo: view.repo,
    link: origin ? `${origin}/project/${view.owner}/${view.repo}?${new URLSearchParams({ ...(q.workstream ? { ws: q.workstream } : {}), item: q.id })}` : null,
    forTask: Boolean(q.forTask), label: queueRef(q),
  });
  // How to decide it. In the assistant: the drawer's assistant row opens it with
  // the item and the question (#159), so this only says so. On the command
  // line: each command on its own line with a Copy button (#142). `label` is
  // what a line shows, clipped to fit; `text` is what Copy takes, whole.
  // The id is the item's own word for itself, read out of a file anybody with write
  // access to the repository can edit, and Copy puts it where a terminal will run
  // it. So a command is offered only for an id made of plain characters.
  const plainId = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(q.id));
  const decide = [
    q.forTask
      ? { note: `Open your assistant with the icons below, or tell it: "Accept ${ref || 'this'}", or "Feedback ${ref || 'this'}" saying what to change. The task stays open until you accept.` }
      : { note: `Open your assistant with the icons below, or tell it: "Approve ${ref || 'this'}"${ref ? '' : ' (name it by what it says)'} with or without its tasks, or "Reject ${ref || 'this'}" with a reason.` },
    ...(plainId ? [
      { where: 'On the command line', label: `teamctx review approve ${q.id}`, text: `teamctx review approve ${q.id}` },
      { where: 'On the command line', label: `teamctx review reject ${q.id} --reason "…"`, text: `teamctx review reject ${q.id} --reason "…"` },
    ] : [
      { note: 'The command line commands are not shown for this item, because its id has unusual characters in it. Use your assistant.' },
    ]),
  ];
  const label = ref || title.slice(0, 40);
  const date = q.createdAt ? String(q.createdAt).slice(5, 10) : '';
  return `<div class="q${marked ? ' marked' : ''}" id="r-${esc(q.id)}" data-text="${esc(title)}" data-kind="${esc(`Waiting on you${ref ? ` · ${queueRef(q) || ref}` : ''}`)}"
  data-summary="${esc(`Proposed by ${q.author || 'someone'}${VIA[q.source] ? ` ${VIA[q.source]}` : ''}${date ? ` on ${date}` : ''}.`)}"
  data-who="${esc(q.author || '')}" data-review="" data-ws="${esc(q.workstream || '')}" data-queue="1"
  data-changes="${esc(JSON.stringify(changes))}" data-outputs="${esc(JSON.stringify(outputs))}" data-reach="${esc(JSON.stringify(Array.isArray(q.reachLines) ? q.reachLines : []))}" data-checks="${esc(JSON.stringify(checks))}" data-decide="${esc(JSON.stringify(decide))}"
  data-history="${esc(JSON.stringify(historyData(q.history, view.agents)))}"
  data-ask="${escAttr(prompt.split('\n\n')[0])}" data-prompt="${escAttr(prompt)}">
  <span class="num">${esc(ref || '—')}</span>
  <span class="what"><button type="button" class="qmain" title="${esc(title)}">${esc(title)}</button></span>
  <span class="qicons">
    <button type="button" class="qicon" data-open="view" aria-label="View ${esc(label)}" title="View details">${EYE}</button>
    <button type="button" class="qicon rv" data-open="review" aria-label="Review ${esc(label)}: approve or reject" title="Review: approve or reject">${REVIEW}</button>
  </span>
  <span class="sub">${whoChip(q.author, view.agents)}<span class="where">· ${esc(where)}${date ? ` · ${esc(date)}` : ''}</span>${checks.length ? `<span class="chip warn">⚠ ${checks.length} to check against the record</span>` : ''}${q.taskAlreadyDone ? '<span class="chip">task already marked done</span>' : ''}</span>
</div>`;
}

// ---- the main column --------------------------------------------------------

/**
 * `{ main, selected }`: the waiting card and one section per part with something
 * to show, for the part selected and everything inside it. A link to a task or a
 * waiting item that is outside the selection widens it to the whole project, so
 * what was pointed at is always on the page.
 */
export function workHtml({ view, selected, item, history, origin, base }) {
  const parts = view.workstreams || [];
  const allTasks = [...view.tasks.open, ...view.tasks.done];
  const pending = Array.isArray(view.pending) ? view.pending : null;
  const target = allTasks.find(t => t.id === item) || (pending || []).find(q => q.id === item);
  if (target && selected !== null && !covered(parts, selected).includes(target.workstream ?? null)) selected = null;

  const ids = covered(parts, selected);
  const whole = selected === null;
  const inScope = (ws) => (ws === null ? whole : ids.includes(ws));
  const waiting = (pending || []).filter(q => inScope(q.workstream ?? null));
  const inbox = waiting.length
    ? `<section class="inbox" aria-labelledby="inbox-h"><h2 id="inbox-h">Waiting on you · ${waiting.length}</h2>${waiting.map(q => waitingItem({ q, view, origin, marked: q.id === item })).join('')}</section>`
    : '';

  const done = allTasks.filter(t => t.status === 'done' && ids.includes(t.workstream));
  const sections = ids.map(id => {
    const w = parts.find(p => p.id === id);
    if (!w) return '';
    const tasks = allTasks.filter(t => t.workstream === id && (t.status === 'open' || history || t.id === item));
    // Inside a selected part, its own name; for the parts inside it, where they sit.
    const name = id === selected ? w.name : workstreamLocation(parts, id, view.project);
    // A part with nothing open is still a part of the work. Left off the page, a
    // project of new workstreams read as an empty one.
    const body = tasks.length
      ? `<div class="trows">${tasks.map(t => taskRow({ t, view, origin, marked: t.id === item })).join('')}</div>`
      : `<div class="noTasks"><p class="empty">${allTasks.some(t => t.workstream === id)
        ? 'No open tasks in this workstream.' : 'No tasks found in this workstream.'}</p>`
        + `<button type="button" class="mk-tasks" data-panel="dp-ws-${esc(id)}" data-intent="tasks">Create new tasks</button></div>`;
    return `<section class="wsec" id="ws-${esc(id)}"><h2><span class="wsn">${esc(w.number ?? '')}</span>${esc(name)}`
      + `${ctxButton(`dp-ws-${id}`, `Context for ${name}`)}</h2>${body}</section>`;
  }).join('');

  const empty = !parts.length
    ? '<p class="empty">No work yet — ask your assistant to add a workstream, then its tasks.</p>'
    : '';
  const linkTo = (on) => {
    const query = new URLSearchParams({ ...(selected ? { ws: selected } : {}), ...(on ? { history: '1' } : {}) }).toString();
    return query ? `${base}?${query}` : base;
  };
  // Archived tasks live in the history view too (#320). They are counted apart
  // so the label still reads "N done" when there are none, which is the common
  // case, and gains ", M archived" only when some are.
  const archived = allTasks.filter(t => t.status === 'archived' && ids.includes(t.workstream));
  const retiredCount = done.length + archived.length;
  const historyLabel = archived.length
    ? `Show history (${done.length} done, ${archived.length} archived)`
    : `Show history (${done.length} done)`;
  const historyLink = retiredCount || history
    ? `<p class="hist"><a href="${esc(linkTo(!history))}">${history ? 'Hide history' : historyLabel}</a></p>` : '';
  return { main: `${inbox}${sections}${empty}${historyLink}`, selected };
}
