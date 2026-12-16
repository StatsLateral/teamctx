/**
 * How the deployment gets a token to read and write a project's repository on
 * behalf of someone who has no GitHub credential of their own — a Google-signed
 * member or an agent (#110).
 *
 * Two sources, in order:
 *   1. A **GitHub App installation** on the project's repository. The token is
 *      minted fresh, scoped to that repository, and expires in an hour.
 *   2. The **legacy lent OAuth token** (`projectGhCred`), a user token with full
 *      `repo` scope. Kept working through the migration; the installation is
 *      preferred over it when a project has one.
 *
 * Everywhere that used to read `(await kvGet(keys.projectGhCred))?.token` calls
 * `projectRepoToken` instead, so the installation path reaches all of them at
 * once when the install flow lands. Until a project records an installation,
 * this resolves to exactly the legacy token, so it is a no-op for every existing
 * deployment.
 */
import { kvGet, kvSet, keys } from './kv.js';
import { installationTokenFor } from './github-app.js';

/**
 * The credential a project lends, resolved to a usable token, or `null` when it
 * lends none. Returns `via` so a caller can tell an App installation from a
 * legacy lent token, and the stored record behind it.
 *
 * @returns {Promise<{ token: string, via: 'installation'|'lent', installation?: object, lent?: object }|null>}
 */
export async function projectRepoCredential(owner, repo, env = process.env) {
  const installation = await kvGet(keys.projectInstallation(owner, repo));
  if (installation?.installationId) {
    // Once a project is on an installation, that is the only credential — a
    // failed mint reads as no access, never a silent widening back to the
    // broader legacy token. Minting throws when the install was uninstalled
    // (GitHub 404s it), which is how uninstalling cuts access on the next
    // request; any failure here fails closed.
    let token = null;
    try {
      // Scope the token to this repo even if the App was installed on all of
      // them, so a project never holds a token broader than its own repository.
      token = await installationTokenFor(installation.installationId, env, [repo]);
    } catch (e) {
      // Fail closed, but say why: a bad key or a removed install must not read
      // back as "access no longer lent". The error class only — never the key.
      console.error(`projectRepoCredential: minting an installation token for ${owner}/${repo} failed (${e?.name || 'Error'}); treating as no access.`);
      token = null;
    }
    return token ? { token, via: 'installation', installation } : null;
  }
  const lent = await kvGet(keys.projectGhCred(owner, repo));
  if (lent?.token) return { token: lent.token, via: 'lent', lent };
  return null;
}

/** Just the token a project lends, or `null`. The common case. */
export async function projectRepoToken(owner, repo, env = process.env) {
  const cred = await projectRepoCredential(owner, repo, env);
  return cred?.token || null;
}

/**
 * Whether a project lends any GitHub access at all — an installation or a legacy
 * token — without minting a token to find out. For the "is access lent" gates.
 */
export async function projectLendsAccess(owner, repo) {
  const installation = await kvGet(keys.projectInstallation(owner, repo));
  if (installation?.installationId) return true;
  return !!(await kvGet(keys.projectGhCred(owner, repo)))?.token;
}

/**
 * The legacy lent OAuth token is a user token that GitHub can stop honouring out
 * from under us — most likely because GitHub caps how many tokens a user has per
 * OAuth app and rotates older ones away as the manager signs in again, though we
 * have not confirmed that is the cause. When a read made with it is refused, we
 * record that here so the manager is told lending has lapsed instead of every
 * member quietly being locked out (#364). The marker is specific to the lent
 * path; an App installation (#110) mints fresh tokens and owns its own failures.
 */

/** Record that a project's lent credential was refused in a way that means it
 *  has lapsed: a 401 on the config read, or a repo-level 404 from the web page. */
export async function flagLentAccessBroken(owner, repo, status) {
  await kvSet(keys.projectLentBroken(owner, repo), { status: status || null, at: new Date().toISOString() });
}

/**
 * The lapsed-lending marker for a project, or null. `{ status, at }`.
 *
 * A project on a GitHub App installation does not read through the lent path at
 * all — `projectRepoCredential` prefers the installation, which mints its own
 * fresh tokens and owns its own failures. So a marker left over from its lending
 * days is stale, and reporting it would warn a manager about access the project
 * no longer relies on. Ignore it while an installation exists (one cheap KV read,
 * no token mint), rather than clearing it, so it is still there if the project
 * ever falls back to lending.
 */
export async function lentAccessBroken(owner, repo) {
  if ((await kvGet(keys.projectInstallation(owner, repo)))?.installationId) return null;
  return (await kvGet(keys.projectLentBroken(owner, repo))) || null;
}

/**
 * Clear the lapsed-lending marker. A no-op (no write) when none is set, so a
 * successful read on a healthy project does not churn the store.
 */
export async function clearLentAccessBroken(owner, repo) {
  if (await kvGet(keys.projectLentBroken(owner, repo))) {
    await kvSet(keys.projectLentBroken(owner, repo), null);
  }
}
