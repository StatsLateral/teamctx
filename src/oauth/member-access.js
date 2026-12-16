import { projectRepoCredential, flagLentAccessBroken, clearLentAccessBroken } from './repo-access.js';
import { githubIdsFor } from './ai-keys.js';
import { memberByEmail } from '../../cli/commands/member.core.js';
import { actorFromMember } from '../actor.js';
import { managerKeys, matchesActor } from '../review.js';

/**
 * Let someone with no GitHub account act on a project.
 *
 * A member who signed in with Google brings a verified email and nothing else —
 * no GitHub token, so no session can be built from them and a private repo is
 * unreachable. The project lends its own credential instead.
 *
 * Two checks stand in front of that credential, and neither is optional:
 *
 *   1. The credential is stored under `owner/repo` and looked up by the
 *      `owner`/`repo` in the request URL, so it can only ever serve the project
 *      it was stored for. Those come straight off the URL and are not otherwise
 *      checked — safe until now only because every call ran on the caller's own
 *      token and GitHub 404s a stranger. A lent credential removes that
 *      accident, so the pinning is what replaces it.
 *   2. The verified address must appear on the roster. Without it, any Google
 *      account anywhere would be a member of every project that lends a
 *      credential.
 */
export class MemberAccessError extends Error {
  /**
   * `reason` is a short fixed code (`not_lent`, `config_unreadable_404`,
   * `config_unparsable`, `not_on_roster`) that is safe to log: it never carries
   * an address, a token or any text from the request, unlike the message.
   */
  constructor(message, reason = 'denied') {
    super(message);
    this.code = 'MEMBER_ACCESS_DENIED';
    this.reason = reason;
  }
}

export async function readConfigJson({ owner, repo, token, ref }) {
  const url = new URL(`https://api.github.com/repos/${owner}/${repo}/contents/.teamctx/config.json`);
  if (ref) url.searchParams.set('ref', ref);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) {
    throw new MemberAccessError(
      `The credential this project lends can no longer read ${owner}/${repo} (GitHub said ${res.status}).`,
      `config_unreadable_${res.status}`);
  }
  const body = await res.json();
  try {
    return JSON.parse(Buffer.from(body.content || '', 'base64').toString('utf8'));
  } catch {
    throw new MemberAccessError(`${owner}/${repo} has no readable .teamctx/config.json.`, 'config_unparsable');
  }
}

export async function resolveGoogleMember({ googleUser, owner, repo }) {
  const cred = await projectRepoCredential(owner, repo);
  if (!cred) {
    throw new MemberAccessError(
      `This project (${owner}/${repo}) has not turned on GitHub access, so it cannot yet sign in a member who has no GitHub account. `
      + "Ask the project's manager to turn it on from the teamctx settings page, then try again.", 'not_lent');
  }
  const token = cred.token;

  // Always the default branch, never a ref the caller names. A removed member
  // could otherwise point at an old branch where they are still listed.
  let config;
  try {
    config = await readConfigJson({ owner, repo, token });
  } catch (e) {
    // A lent OAuth token GitHub has stopped honouring locks out every member at
    // once, and only the manager can fix it (#364). A 401 is the unambiguous
    // signal: the token itself was refused. A bare 404 on the config file is not
    // — the repo may simply have no `.teamctx/config.json` yet — so it is left to
    // the generic message rather than raising a false "lapsed" alarm. Record the
    // 401 so the manager is told, and tell the member plainly that the fault is
    // on the project's side, not their own sign-in — naming the manager, never
    // the lender (who need not be the manager, and whose address this would leak
    // to any Google account, since it is thrown before the roster check).
    if (cred.via === 'lent' && e.reason === 'config_unreadable_401') {
      // Recording the lapse must never replace the lapse message with an
      // unrelated store error — the member should always read why they are out.
      try { await flagLentAccessBroken(owner, repo, 401); } catch (err) {
        console.error(`resolveGoogleMember: recording the lapsed lending for ${owner}/${repo} failed (${err?.name || 'Error'}); showing the member the lapse message anyway.`);
      }
      throw new MemberAccessError(
        "This project's access to GitHub has lapsed, so it cannot check who is on the team right now. "
        + "Ask the project's manager to renew it on the teamctx settings page, then try again.",
        e.reason);
    }
    throw e;
  }
  // A read went through on the lent credential, so any lapse it had is over.
  // Clearing is best-effort: a store hiccup here must not fail a good read.
  if (cred.via === 'lent') {
    try { await clearLentAccessBroken(owner, repo); } catch { /* stale marker clears on the next good read */ }
  }

  // An email address is the one identity every surface can agree on: a clone
  // reads it from `git config`, and Google hands it over verified. So a Google
  // sign-in resolves into the same `git:<email>` namespace a clone uses, which
  // is what lets one person be recognised whichever way they arrive.
  const asGit = {
    key: `git:${googleUser.email}`,
    name: googleUser.name,
    login: null,
    email: googleUser.email,
    source: 'google',
    // The GitHub accounts this address has proved it owns, recorded when the
    // same person last signed in with GitHub and it handed over their verified
    // address. A project created from a GitHub sign-in that exposed no address
    // is gated on `github:<id>`, which this sign-in could otherwise never match
    // — so whoever made the project was refused from it for coming back the way
    // they tell everybody else to.
    keys: (await githubIdsFor(googleUser.email)).map(id => `github:${id}`),
  };

  // Checked before the roster, not after it. A project created before `init`
  // started adding its creator has no entry for them at all, and one created
  // since has an entry with no workstreams on it — which reads as project-wide,
  // not as nothing. Either way the gate is what answers here, so the manager is
  // not turned away from their own project for signing in the way they tell
  // everyone else to.
  const gate = managerKeys(config);
  if (gate.some(k => matchesActor(k, asGit))) {
    return { ghToken: token, actor: asGit, member: null, isManager: true };
  }

  const member = memberByEmail(config.members, googleUser.email);
  if (!member) {
    // Naming the address is deliberate: signing in with the wrong Google
    // account is the likely mistake, and "you are not a member" without saying
    // who it thinks you are gives nobody anything to act on.
    throw new MemberAccessError(
      `${googleUser.email} is not on the ${owner}/${repo} roster. `
      + 'Ask the manager to add that exact address, or sign in with the one they invited.', 'not_on_roster');
  }

  return { ghToken: token, actor: actorFromMember(member, googleUser), member };
}
