import { readFileSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from 'fs';
import { join, dirname } from 'path';
import { getCurrentSession } from './session-context.js';
import { getPersonName } from './person-name.js';
import { getTeamctxDir } from './storage.js';
import { kvGet, kvSet, keys } from './oauth/kv.js';
import { isProjectLevel } from './project-level.js';
import { ensureGitignored, LOCAL_DIR } from './local-dir.js';
import { rosterEntry } from './member-scope.js';

/**
 * Per-user settings.
 *
 * Some of what lives in `.teamctx/config.json` is not a property of the project
 * at all — it is a property of the person using it. The active workstream is the
 * clearest case: it is a pointer, the same way git's HEAD is a pointer, and git
 * pointedly does not push HEAD. Committing it means one person switching
 * workstream switches it for everyone.
 *
 * So those fields move here, and never into the repo:
 *
 *   hosted MCP  → KV, keyed by actor + project
 *   CLI / stdio → <teamctxDir>/.local/prefs.json, gitignored
 *
 * Resolution order everywhere is: explicit argument → user preference →
 * project default (config.json) → built-in. The bottom two layers are exactly
 * today's behavior, so a project whose users have set no preferences behaves
 * identically to before.
 *
 * Stored shape: { name?, activeWorkstream? }
 */

const PREFS_FILE = 'prefs.json';

/** The numeric id behind a `github:<id>` actor key, or null for any other key. */
function githubIdOf(actor) {
  const m = /^github:(.+)$/.exec(actor?.key || '');
  return m ? m[1] : null;
}

/**
 * CLI callers usually omit `teamctxDir` and let the storage layer find it, so
 * mirror that here rather than making every call site pass one.
 */
function localDir(teamctxDir) {
  return typeof teamctxDir === 'string' && teamctxDir ? teamctxDir : getTeamctxDir();
}

function localPrefsPath(teamctxDir) {
  return join(localDir(teamctxDir), LOCAL_DIR, PREFS_FILE);
}

function readLocalFile(teamctxDir) {
  try {
    const parsed = JSON.parse(readFileSync(localPrefsPath(teamctxDir), 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The local file is keyed by actor rather than holding a bare settings object.
 * One clone is normally one person, but shared machines and `su` sessions exist,
 * and keying costs nothing.
 */
function readLocal(actorKey, teamctxDir) {
  const byActor = readLocalFile(teamctxDir);
  const entry = byActor[actorKey];
  return entry && typeof entry === 'object' ? entry : {};
}

function writeLocal(actorKey, next, teamctxDir) {
  const byActor = readLocalFile(teamctxDir);
  byActor[actorKey] = next;
  const file = localPrefsPath(teamctxDir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(byActor, null, 2)}\n`);
  ensureGitignored(teamctxDir);
}


/** Read this actor's preferences. Returns {} when none are set. */
export async function readPrefs(actor, teamctxDir) {
  const actorKey = actor?.key;
  if (!actorKey) return {};

  const session = getCurrentSession();
  if (session) {
    // No KV configured falls back to an in-process Map inside kv.js, which on
    // serverless means preferences do not persist. Degraded, but never fatal.
    try {
      return (await kvGet(keys.prefs(actorKey, session.owner, session.repo))) || {};
    } catch {
      return {};
    }
  }
  return readLocal(actorKey, teamctxDir);
}

/** Merge `patch` into this actor's preferences and persist. Returns the merged set. */
export async function writePrefs(actor, patch, teamctxDir) {
  const actorKey = actor?.key;
  if (!actorKey) throw new Error('cannot save preferences without an actor');

  const merged = { ...(await readPrefs(actor, teamctxDir)), ...patch };
  // A null/undefined value clears the preference rather than storing a blank,
  // so the setting falls back to the derived value again instead of shadowing
  // it forever with an identical-looking string.
  const next = Object.fromEntries(
    Object.entries(merged).filter(([, v]) => v !== null && v !== undefined),
  );

  const session = getCurrentSession();
  if (session) {
    await kvSet(keys.prefs(actorKey, session.owner, session.repo), next);
    return next;
  }
  writeLocal(actorKey, next, teamctxDir);
  return next;
}

/**
 * Where this caller is working, or `null` for the project itself.
 *
 * `main` used to be the fallback, and was also the project — so "nowhere in
 * particular" and "the project" were the same answer by accident. They are the
 * same answer on purpose now, and `null` says so: after migration there is no
 * `main` to fall back to, and a caller who has never chosen a workstream is
 * working on the project.
 *
 * A stored `main` still resolves here rather than being rejected: preferences
 * outlive the thing they point at. `config.activeWorkstream` survives as the
 * project default, what somebody who has never switched sees.
 */
export async function resolveActiveWorkstream({ actor, config, teamctxDir } = {}) {
  const prefs = await readPrefs(actor, teamctxDir);
  const chosen = prefs.activeWorkstream || config?.activeWorkstream || null;
  return isProjectLevel(chosen) ? null : chosen;
}

/**
 * Display name for this actor, with where it came from.
 *
 * The source describes the *name*, not the actor: someone authenticated via
 * GitHub who has set their own handle is `override`, not `github`. Callers that
 * surface provenance (get_status, teamctx status) would otherwise claim the
 * name came from GitHub when it did not.
 */
export async function resolveIdentity({ actor, config, teamctxDir } = {}) {
  const prefs = await readPrefs(actor, teamctxDir);
  if (prefs.name) return { name: prefs.name, source: 'override' };
  // The name the manager gave a signed-in member on the roster wins over
  // anything they derived or chose for themselves. A GitHub sign-in would
  // otherwise show their login; a Google sign-in, their Google profile name.
  // Consult the roster for either — before the person's own chosen name below —
  // so a manager's roster name is never beaten by the name a Google member set
  // for themselves. (A member named one way through Google and another through
  // GitHub was two people: tasks assigned to "Ashutosh" never reached
  // "satyagya1".) A local clone (source 'git') is left out on purpose: one
  // clone is one person, and their own git-config name is theirs to keep.
  if (actor?.source === 'github' || actor?.source === 'google') {
    const member = rosterEntry(config, actor);
    if (member?.name) return { name: member.name, source: 'roster' };
  }
  // The person's own answer to "what should we call you?", asked once at hosted
  // sign-up and kept at the person level so it follows them across projects. It
  // fills the gap only where the roster named nobody. Consulted in hosted mode
  // alone — a CLI clone's prefs file above already is its one person's name.
  if (getCurrentSession()) {
    const chosen = await getPersonName({ email: actor?.email, githubId: githubIdOf(actor) });
    if (chosen) return { name: chosen, source: 'chosen' };
  }
  if (actor?.name) return { name: actor.name, source: actor.source };
  if (config?.me) return { name: config.me, source: 'config' };
  return { name: 'unknown', source: 'fallback' };
}

/** Display name for this actor: their own override wins over the derived one. */
export async function resolveDisplayName({ actor, config, teamctxDir } = {}) {
  return (await resolveIdentity({ actor, config, teamctxDir })).name;
}
