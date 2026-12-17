import { kvGet, kvSet, keys } from './oauth/kv.js';

/**
 * The name a person chose for themselves — "what should we call you?" — asked
 * once at hosted sign-up and reused everywhere that person is named.
 *
 * This is deliberately person-level, not per-project: it follows the person
 * across every project they touch, so they answer once rather than once per
 * repository. A project's own roster name still wins for that project (see
 * resolveIdentity in src/prefs.js); this only fills the gap where the roster
 * has none.
 *
 * It lives in KV, keyed by address first — both a GitHub and a Google sign-in
 * carry one, and the two identities are already tied together by address
 * elsewhere — and by the numeric GitHub id as a fallback, for the rare sign-in
 * that exposes no address, so that person is still asked only once.
 *
 * Local (CLI) callers have no person store: one clone is one person, so the
 * per-actor prefs file already is their name. This module is a no-op there.
 */

function norm(name) {
  const s = typeof name === 'string' ? name.trim() : '';
  // A sane cap so a stray paste cannot become somebody's display name forever.
  return s ? s.slice(0, 80) : '';
}

/** Read the chosen name for this person, or `null` when they have none yet. */
export async function getPersonName({ email, githubId } = {}) {
  try {
    if (email) {
      const rec = await kvGet(keys.personName(email));
      if (rec?.name) return rec.name;
    }
    if (githubId !== undefined && githubId !== null && githubId !== '') {
      const rec = await kvGet(keys.personNameById(githubId));
      if (rec?.name) return rec.name;
    }
  } catch {
    // A degraded store never blocks a sign-in or a tool call; the name just
    // falls back to the derived one until the store is reachable again.
    return null;
  }
  return null;
}

/**
 * Save the chosen name for this person. Writes under every identifier we have,
 * so the same name is found whether they next arrive by address or by id.
 * Returns the stored name, or `''` when the name was blank (nothing written).
 */
export async function setPersonName({ email, githubId, name } = {}) {
  const clean = norm(name);
  if (!clean) return '';
  const rec = { name: clean, at: new Date().toISOString() };
  if (email) await kvSet(keys.personName(email), rec);
  if (githubId !== undefined && githubId !== null && githubId !== '') {
    await kvSet(keys.personNameById(githubId), rec);
  }
  return clean;
}

/** Whether this person still needs to be asked — no chosen name on file yet. */
export async function needsNameAsk({ email, githubId } = {}) {
  return !(await getPersonName({ email, githubId }));
}
