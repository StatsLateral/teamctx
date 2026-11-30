import { kvIncr, keys } from './kv.js';

const DAY_SECONDS = 24 * 60 * 60;

/**
 * How many files one signed-in person may pull in by URL in a UTC day (#258).
 *
 * `attach_file_from_url` fetches bytes (up to the page-upload cap) from any
 * public URL the model names. Only a signed-in person can reach it — an agent
 * token cannot, because the by-URL fetch is not one of an agent's three tools,
 * so the agent's own daily contribution limit never covers this path. This is
 * the per-person cap that does: generous enough to stay out of ordinary use,
 * low enough that one account cannot have the server fetch without bound.
 */
export const DAILY_URL_FETCH_LIMIT = 50;

/**
 * Count one by-URL fetch against a person's daily cap, atomically, and say
 * whether it is allowed. Keyed on the caller's stable actor key per UTC day;
 * the counter is incremented on every *attempt*, so probing a run of URLs spends
 * the budget the same as fetching real files does. `resetsAt` is the next UTC
 * midnight. Mirrors `takeDailyContribution`, for the human path.
 */
export async function takeDailyUrlFetch({ key, limit = DAILY_URL_FETCH_LIMIT, now = new Date() } = {}) {
  const who = String(key || 'anon');
  const day = now.toISOString().slice(0, 10);
  const resetsAt = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_SECONDS * 1000).toISOString();
  const used = await kvIncr(keys.urlFetchDaily(who, day), { ttlSeconds: 2 * DAY_SECONDS });
  if (used > limit) return { ok: false, used: limit, limit, resetsAt };
  return { ok: true, used, limit, resetsAt };
}
