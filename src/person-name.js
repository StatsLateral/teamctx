import { kvGet, kvSet, kvDelete, keys } from './oauth/kv.js';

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

/** Whether a GitHub id is present (0 is not a real id, but '' and null are the gaps). */
function hasId(githubId) {
  return githubId !== undefined && githubId !== null && githubId !== '';
}

/** The stored record for this person — `{ name?, asked?, at }` — or null. */
async function readRecord({ email, githubId } = {}) {
  try {
    if (email) {
      const rec = await kvGet(keys.personName(email));
      if (rec) return rec;
    }
    if (githubId !== undefined && githubId !== null && githubId !== '') {
      const rec = await kvGet(keys.personNameById(githubId));
      if (rec) return rec;
    }
  } catch {
    // A degraded store never blocks a sign-in or a tool call; the name just
    // falls back to the derived one until the store is reachable again.
    return null;
  }
  return null;
}

/** Read the chosen name for this person, or `null` when they have none yet. */
export async function getPersonName(id = {}) {
  return (await readRecord(id))?.name || null;
}

/**
 * Save the chosen name for this person. Writes under every identifier we have,
 * so the same name is found whether they next arrive by address or by id.
 * Returns the stored name, or `''` when the name was blank (nothing written).
 */
export async function setPersonName({ email, githubId, name } = {}) {
  const clean = norm(name);
  if (!clean) return '';
  // Keep the identifiers in the record itself, so a later clear that knows only
  // one of them can still find and remove the other copy.
  const rec = { name: clean, at: new Date().toISOString() };
  if (email) rec.email = email;
  if (hasId(githubId)) rec.githubId = githubId;
  if (email) await kvSet(keys.personName(email), rec);
  if (hasId(githubId)) await kvSet(keys.personNameById(githubId), rec);
  return clean;
}

/**
 * Clear the chosen name, so it falls back to the derived one again (never a
 * full address). Used when someone empties the name field in settings.
 */
export async function clearPersonName({ email, githubId } = {}) {
  // Read the record first and remove it under every identifier it was stored
  // with, not only the ones this caller happens to know. A /me clear in a Google
  // session knows no GitHub id; without this the id-keyed copy would survive and
  // a later id-only read would resurrect the old name.
  const rec = await readRecord({ email, githubId });
  const emails = new Set([email, rec?.email].filter(Boolean));
  const ids = new Set([githubId, rec?.githubId].filter(hasId));
  for (const e of emails) await kvDelete(keys.personName(e));
  for (const id of ids) await kvDelete(keys.personNameById(id));
}

/**
 * Mark that this person has been asked, without storing a name — so someone who
 * skips the question is not nagged again at every sign-in. A later real answer
 * overwrites this. Never clobbers a name that is already there.
 */
export async function markNameAsked({ email, githubId } = {}) {
  if (await getPersonName({ email, githubId })) return;
  const rec = { asked: true, at: new Date().toISOString() };
  if (email) rec.email = email;
  if (hasId(githubId)) rec.githubId = githubId;
  if (email) await kvSet(keys.personName(email), rec);
  if (hasId(githubId)) await kvSet(keys.personNameById(githubId), rec);
}

/**
 * Whether this person still needs the question — no chosen name, and they have
 * not already been asked (and skipped).
 */
export async function needsNameAsk(id = {}) {
  const rec = await readRecord(id);
  return !(rec && (rec.name || rec.asked));
}
