import { execFile } from 'child_process';
import { promisify } from 'util';
import { readConfig, writeConfig } from '../../src/storage.js';
import { commitContext, pushContext } from '../../src/git.js';
import { resolveActor, NEUTRAL_NAME } from '../../src/actor.js';
import { recordedKey } from '../../src/recorded-key.js';
import { managerKeys, matchesActor } from '../../src/review.js';
import { scrubMemberFromProject } from '../../src/scrub-member.js';
import { resolveDisplayName } from '../../src/prefs.js';
import { assertManager } from './review.core.js';
import { assertJoinableContext } from '../../src/context-gate.js';
import { agentKey, agentOnRoster } from '../../src/agents.js';

const execFileAsync = promisify(execFile);

/**
 * Who is on this project.
 *
 * A teamctx project has a manager and, implicitly, anyone holding a clone — it
 * has never known who the team is. That leaves contributions attributed to
 * whatever `git config user.name` happens to say, and task owners as free text
 * where "Priya" and "priya" are two people.
 *
 * A member record reuses the actor key from src/actor.js rather than inventing
 * an identity scheme, so a member joins up with the contributions they have
 * already made and with the authorKey grouping `teamctx stats` counts by.
 *
 * Members are project-wide by default. A member may instead be scoped to named
 * workstreams, which is enforced for anyone reaching the project through the
 * server on its lent credential — they have no repository access of their own,
 * so the server is their only path. For anyone holding a clone it stays what it
 * always was, a label over a repo they can read in full; `addMember` says so
 * rather than implying a wall that is not there. See src/member-scope.js.
 */

export class MemberNotFoundError extends Error {
  constructor(ref) {
    super(`no member "${ref}" on this project`);
    this.code = 'MEMBER_NOT_FOUND';
  }
}

export class MemberExistsError extends Error {
  constructor(member) {
    super(`${member.login || member.email || member.name} is already a member`);
    this.code = 'MEMBER_EXISTS';
    this.member = member;
  }
}

export class InviteNeedsLoginError extends Error {
  constructor() {
    super('inviting a collaborator needs a GitHub username — an email address cannot be invited');
    this.code = 'INVITE_NEEDS_LOGIN';
  }
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * A GitHub handle or an email, told apart by shape.
 *
 * Only the handle form can ever be invited to the repository — GitHub's
 * collaborator endpoint takes a username and nothing else.
 */
export function parseMemberRef(ref) {
  const s = String(ref ?? '').trim().replace(/^@/, '');
  if (!s) throw new Error('a GitHub username or email address is required');
  if (EMAIL.test(s)) return { email: s, login: null };
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(s)) {
    throw new Error(`"${ref}" is neither a GitHub username nor an email address`);
  }
  return { email: null, login: s };
}

export function listMembers({ teamctxDir } = {}) {
  return readConfig(teamctxDir).members || [];
}

/** Match on any of the things a person might be called. */
function findMember(members, ref) {
  const s = String(ref ?? '').trim().replace(/^@/, '').toLowerCase();
  // The neutral name is shared by everyone added by address with no name, so it
  // identifies nobody; matching it would silently act on an arbitrary one. Such
  // a member is still reachable by their key, email or login (issue #357).
  const byName = s !== NEUTRAL_NAME.toLowerCase();
  return members.find(m => [m.key, m.login, m.email, ...(byName ? [m.name] : [])]
    .some(v => v && String(v).toLowerCase() === s));
}

/**
 * Attribute a commit to a GitHub account without exposing a private address.
 *
 * `<id>+<login>@users.noreply.github.com` is the form GitHub itself issues, and
 * it is what makes a commit show up against the right profile. Without an id
 * the login-only form still attributes; without a login there is nothing to
 * attribute to and the caller falls back to the actor's own email.
 */
/**
 * The roster entry for a verified email address, or null.
 *
 * This is the gate in front of the project's shared GitHub credential, so it
 * takes an address Google has already vouched for and nothing else. Matching on
 * a claimed address would make the roster decorative: anyone could name someone
 * else's invite and be handed the project's write access.
 *
 * Matched case-insensitively because email addresses are, and because the
 * manager types the invite by hand.
 */
export function memberByEmail(members, email) {
  const wanted = String(email ?? '').trim().toLowerCase();
  if (!wanted) return null;
  return (members || []).find(m => String(m.email ?? '').toLowerCase() === wanted) || null;
}

export function noreplyEmail({ key, login } = {}) {
  if (!login) return null;
  const id = /^github:(\d+)$/.exec(key || '')?.[1];
  return id
    ? `${id}+${login}@users.noreply.github.com`
    : `${login}@users.noreply.github.com`;
}

async function commitAndPush(config, message, projectDir, actor) {
  await commitContext(message, {
    ...(projectDir ? { cwd: projectDir } : {}),
    ...(actor ? { author: { name: actor.name, email: noreplyEmail(actor) } } : {}),
  });
  if (!config.autoPush) return { committed: true, pushed: false };
  try {
    await pushContext(projectDir ? { cwd: projectDir } : undefined);
    return { committed: true, pushed: true };
  } catch (err) {
    return { committed: true, pushed: false, pushError: err.message?.split('\n')[0] || 'push failed' };
  }
}

/**
 * Invite someone to the repository.
 *
 * Separate from adding them to the roster on purpose: inviting a person to a
 * GitHub repository is a bigger act than noting them on a list, and it fails
 * for reasons that have nothing to do with teamctx — no `gh`, a token without
 * `repo`, not an admin of the repo. The caller keeps the roster entry either
 * way; rolling one back because GitHub was unavailable would be the wrong
 * trade.
 */
// GitHub collaborator levels, least to most. On the hosted path teamctx never
// invites above `push`; a higher ask is clamped down to it.
const PERMISSION_RANK = { pull: 0, triage: 1, push: 2, maintain: 3, admin: 4 };
const HOSTED_MAX = 'push';
function capHostedPermission(permission) {
  // Fail closed: an unknown value (a custom organisation role name, odd casing)
  // could carry more than `push`, so it is capped the same as a known higher one.
  const level = String(permission ?? '').trim().toLowerCase();
  const rank = PERMISSION_RANK[level];
  if (rank === undefined) return HOSTED_MAX;
  return rank > PERMISSION_RANK[HOSTED_MAX] ? HOSTED_MAX : level;
}

export async function inviteCollaborator({
  login, owner, repo, permission = 'push', projectDir, ghToken,
} = {}) {
  if (!login) throw new InviteNeedsLoginError();
  if (!owner || !repo) throw new Error('the repository owner and name are required to invite');

  const path = `repos/${owner}/${repo}/collaborators/${login}`;

  // Hosted: the caller's OAuth token already carries `repo`, which is what the
  // collaborator endpoint needs. Cap the invite at `push` on this path
  // (GHSA-4997-47j2-9w2q, step 5): the token belongs to whoever signed in, and
  // nothing teamctx does needs a collaborator above `push`, so a stolen token
  // must not be able to invite an admin to a project the victim manages.
  if (ghToken) {
    const res = await globalThis.fetch(`https://api.github.com/${path}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${ghToken}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ permission: capHostedPermission(permission) }),
    });
    // 201 creates an invitation; 204 means they already had access.
    if (res.status === 204) return { invited: false, alreadyCollaborator: true };
    if (res.ok) return { invited: true, alreadyCollaborator: false };
    const body = await res.json().catch(() => ({}));
    throw new Error(`github: ${body.message || `could not invite ${login} (${res.status})`}`);
  }

  // Local: `gh` is already a dependency of `teamctx setup`, and a normal
  // `gh auth login` yields the `repo` scope this needs.
  try {
    const { stdout } = await execFileAsync('gh', [
      'api', '-X', 'PUT', path, '-f', `permission=${permission}`,
    ], projectDir ? { cwd: projectDir } : undefined);
    // A 204 prints nothing; an invitation comes back as JSON.
    return { invited: stdout.trim().length > 0, alreadyCollaborator: stdout.trim().length === 0 };
  } catch (err) {
    const detail = (err.stderr || err.message || '').split('\n').find(l => l.trim()) || 'gh failed';
    throw new Error(`gh: ${detail.trim()}`);
  }
}

export class UnknownWorkstreamsError extends Error {
  constructor(unknown, known) {
    super(`no workstream ${unknown.map(w => `"${w}"`).join(', ')} on this project. Known: ${known.join(', ') || 'none'}.`);
    this.code = 'UNKNOWN_WORKSTREAMS';
    this.unknown = unknown;
  }
}

function normaliseScope(workstreams, config) {
  if (workstreams === undefined || workstreams === null) return null;
  const list = (Array.isArray(workstreams) ? workstreams : [workstreams])
    .map(w => String(w ?? '').trim()).filter(Boolean);
  if (!list.length) return null;
  const known = (config.workstreams || []).map(w => w.id);
  const unknown = list.filter(w => !known.includes(w));
  if (unknown.length) throw new UnknownWorkstreamsError(unknown, known);
  return [...new Set(list)];
}

/**
 * Change which workstreams an existing member may reach.
 *
 * Manager-gated for the same reason `member add` is: scope decides what someone
 * can read, so a member able to widen their own is not scoped at all. Passing
 * nothing clears the scope and returns them to project-wide, which is the shape
 * every member had before this existed.
 */
export async function setMemberWorkstreams({
  ref, workstreams, teamctxDir, projectDir, actor,
} = {}) {
  const config = readConfig(teamctxDir);
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const displayName = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  assertManager(config, { actor: resolved, displayName });

  const members = config.members || [];
  const existing = findMember(members, ref);
  if (!existing) throw new MemberNotFoundError(ref);

  const scope = normaliseScope(workstreams, config);
  // Moving somebody onto a workstream is bringing them onto it for the first
  // time, so it is gated exactly as `member add` is. Clearing a scope widens
  // what they can reach and is checked against the project alone.
  assertJoinableContext({ config, scope, who: existing.name, teamctxDir });

  const updated = { ...existing };
  if (scope) updated.workstreams = scope;
  else delete updated.workstreams;

  const next = members.map(m => (m === existing ? updated : m));
  writeConfig({ ...config, members: next }, teamctxDir);
  const git = await commitAndPush(
    config,
    `member: scope ${updated.name} to ${scope ? scope.join(', ') : 'the whole project'} by ${displayName}`,
    projectDir, resolved,
  );
  return { member: updated, workstreams: scope, ...git };
}

/**
 * Mark a person on the roster as external, or put them back to regular.
 *
 * External is how the team page groups people: an advisor or contractor who
 * shares some of the work, against the people the project belongs to. It changes
 * how they are listed and nothing about what they may reach — that is scope, set
 * on its own. A regular member carries no field at all. Agents are not people
 * and are never external.
 */
export async function setMemberExternal({
  ref, external = true, teamctxDir, projectDir, actor,
} = {}) {
  const config = readConfig(teamctxDir);
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const displayName = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  assertManager(config, { actor: resolved, displayName });

  const members = config.members || [];
  const existing = findMember(members, ref);
  if (!existing) throw new MemberNotFoundError(ref);
  if (existing.kind === 'agent') throw new Error(`${existing.name} is an agent, not a person, so it is not external or regular.`);

  const updated = { ...existing };
  if (external) updated.external = true;
  else delete updated.external;

  writeConfig({ ...config, members: members.map(m => (m === existing ? updated : m)) }, teamctxDir);
  const git = await commitAndPush(
    config,
    `member: ${updated.name} is ${external ? 'external' : 'a regular team member'} (by ${displayName})`,
    projectDir, resolved,
  );
  return { member: updated, external: !!external, ...git };
}

export async function addMember({
  ref, name, invite = false, permission = 'push', workstreams, external = false,
  owner, repo, ghToken, teamctxDir, projectDir, actor, onAdded,
} = {}) {
  const config = readConfig(teamctxDir);
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const displayName = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  assertManager(config, { actor: resolved, displayName });

  const { login, email } = parseMemberRef(ref);
  const members = config.members || [];
  const existing = findMember(members, login || email);
  if (existing) throw new MemberExistsError(existing);
  // An agent's tasks are found by its name, so a person sharing it would be
  // handed the agent's work, and the agent theirs.
  const agentNamed = members.find(m => m.kind === 'agent'
    && [name, login].some(v => v && String(v).trim().toLowerCase() === String(m.name).toLowerCase()));
  if (agentNamed) {
    throw new MemberNameIsAgentError(agentNamed.name);
  }

  // Checked against the project's own workstreams, because a typo here is
  // silent and expensive: it produces a member scoped to a workstream that does
  // not exist, which is a member who can reach nothing and no message saying so.
  const scope = normaliseScope(workstreams, config);

  // Before the invite below, not after. Inviting somebody to a repository and
  // then refusing to put them on the roster is a worse outcome than either
  // succeeding or failing cleanly.
  assertJoinableContext({ config, scope, who: name || login || NEUTRAL_NAME, teamctxDir });

  const member = {
    // Without a GitHub id the login is still stable enough to group by; it is
    // upgraded to github:<id> the first time that person acts.
    key: login ? `github:${login}` : `git:${email}`,
    // Never the email address: it is personal data that would then be copied
    // into owners, authors and commit messages and outlive the membership
    // (issue #357). A neutral label stands in until a real name is given.
    name: name || login || NEUTRAL_NAME,
    login,
    email,
    // Absent rather than empty for a project-wide member, so a roster written
    // before scopes existed and one written after are the same shape.
    ...(scope ? { workstreams: scope } : {}),
    // Absent for a regular member, for the same reason: an older roster and a
    // newer one with nobody external are the same shape.
    ...(external ? { external: true } : {}),
    // By address, like managers — see recordedKey.
    addedBy: recordedKey(resolved),
    addedAt: new Date().toISOString().slice(0, 10),
  };

  // Invite first: if it is going to fail loudly, better before the roster
  // records something the manager may not want.
  let inviteResult = null;
  if (invite) {
    try {
      inviteResult = await inviteCollaborator({
        login, owner, repo, permission, projectDir, ghToken,
      });
    } catch (err) {
      if (err instanceof InviteNeedsLoginError) throw err;
      inviteResult = { invited: false, error: err.message };
    }
  }

  writeConfig({ ...config, members: [...members, member] }, teamctxDir);
  const git = await commitAndPush(config, `member: add ${member.name} by ${displayName}`, projectDir, resolved);
  // Where the person's own list of projects can be told about this one. Only the
  // hosted server has such a list, so it passes this in; elsewhere it is absent.
  // After the roster is written and best effort: the person is on the project
  // either way, and a failure here only means it is missing from their home page
  // until they connect.
  if (onAdded && member.email) {
    try { await onAdded(member); } catch { /* the roster is the record */ }
  }
  return { member, invite: inviteResult, ...git };
}

/**
 * Take someone off the roster.
 *
 * Deliberately does not touch repository access. Conflating the two would make
 * a bookkeeping command destructive, and revoking a collaborator is a decision
 * that belongs on GitHub where it can be seen.
 */
export async function removeMember({ ref, teamctxDir, projectDir, actor, onRemoved } = {}) {
  const config = readConfig(teamctxDir);
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const displayName = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  assertManager(config, { actor: resolved, displayName });

  const members = config.members || [];
  const member = findMember(members, ref);
  if (!member) throw new MemberNotFoundError(ref);

  // A manager is never removed this way. Removal scrubs the person's address
  // from the project, but a manager's address is load-bearing — it is how the
  // gate recognises them and how access they lent is matched back (issue #357).
  // Step them down first, then remove the member they become.
  const asActor = { key: member.key, email: member.email || null, login: member.login || null };
  if (managerKeys(config).some(mk => matchesActor(mk, asActor))) {
    throw new ManagerCannotBeRemovedError(member.name);
  }

  // Take the entry off the roster, then scrub what is left: a `git:<email>` key
  // re-pointed to an opaque form, a display name that is the address rewritten,
  // the `addedBy` references on anyone this person added. One commit covers both.
  writeConfig({ ...config, members: members.filter(m => m !== member) }, teamctxDir);
  const scrub = member.email
    ? scrubMemberFromProject({ teamctxDir, email: member.email })
    : { scrubbed: 0, files: [] };

  const git = await commitAndPush(config, `member: remove ${member.name} by ${displayName}`, projectDir, resolved);

  // The hosted server keeps email-keyed lists the repo cannot reach — the
  // person's project picker and the record of a key they added. Cleared best
  // effort, after the roster is the record either way.
  if (onRemoved && member.email) {
    try { await onRemoved(member); } catch { /* the roster is the record */ }
  }

  return {
    member,
    stillHasRepoAccess: !!member.login,
    scrub,
    // Past commits like `member: add <address>` cannot be rewritten on a shared
    // branch; the caller tells the manager so when an address was in play.
    addressInHistory: !!member.email,
    ...git,
  };
}

export class ManagerCannotBeRemovedError extends Error {
  constructor(name) {
    super(`${name} manages this project and cannot be removed as a member. `
      + 'Hand the primary role over or remove them as a co-manager first, then remove the member.');
    this.code = 'MANAGER_CANNOT_BE_REMOVED';
  }
}

export class MemberNameIsAgentError extends Error {
  constructor(name) {
    super(`"${name}" is the name of an agent on this project. Give this person a different name — `
      + 'tasks are found by name, so they would be handed the agent\'s work.');
    this.code = 'MEMBER_NAME_IS_AGENT';
  }
}

export class AgentNameTakenError extends Error {
  constructor(name) {
    super(`"${name}" is already somebody on this project. Give the agent a name of its own — `
      + 'its tasks are found by name, so it would be handed theirs.');
    this.code = 'AGENT_NAME_TAKEN';
  }
}

/**
 * Put an unattended agent on the roster.
 *
 * The roster, not the token store, is what holds an agent to its workstreams:
 * the scope check reads it for everyone alike, and the entry lands in the
 * repository's history where the rest of the team can see it. The token never
 * touches the repository.
 *
 * Gated like `member add`, and refused on an empty project for the same reason:
 * there is nothing for it to read.
 */
export async function addAgent({
  id, name, workstreams, teamctxDir, projectDir, actor,
} = {}) {
  const config = readConfig(teamctxDir);
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const displayName = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  assertManager(config, { actor: resolved, displayName });

  const trimmed = String(name ?? '').trim();
  if (!trimmed) throw new Error('an agent needs a name');
  if (trimmed.length > 60) throw new Error('an agent\'s name must be 60 characters or fewer');
  if (!id) throw new Error('an agent needs an id');

  const members = config.members || [];
  if (findMember(members, trimmed)) throw new AgentNameTakenError(trimmed);

  const scope = normaliseScope(workstreams, config);
  assertJoinableContext({ config, scope, who: trimmed, teamctxDir });

  const agent = {
    key: agentKey(id),
    name: trimmed,
    kind: 'agent',
    ...(scope ? { workstreams: scope } : {}),
    addedBy: resolved.key,
    addedAt: new Date().toISOString().slice(0, 10),
  };
  writeConfig({ ...config, members: [...members, agent] }, teamctxDir);
  const git = await commitAndPush(config, `agent: add ${agent.name} by ${displayName}`, projectDir, resolved);
  return { agent, ...git };
}

/** Take an agent off the roster. Its token, if still live, is refused from then on. */
export async function removeAgent({ id, teamctxDir, projectDir, actor } = {}) {
  const config = readConfig(teamctxDir);
  const resolved = actor || await resolveActor({ config, cwd: projectDir });
  const displayName = await resolveDisplayName({ actor: resolved, config, teamctxDir });
  assertManager(config, { actor: resolved, displayName });

  const members = config.members || [];
  const agent = agentOnRoster(config, id);
  if (!agent) throw new MemberNotFoundError(id);

  writeConfig({ ...config, members: members.filter(m => m !== agent) }, teamctxDir);
  const git = await commitAndPush(config, `agent: remove ${agent.name} by ${displayName}`, projectDir, resolved);
  return { agent, ...git };
}
