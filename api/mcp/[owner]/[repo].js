import { handleMcpHttp } from '../../../mcp/http.js';
import { TOOLS } from '../../../mcp/server.js';
import { runWithAiKey } from '../../../src/ai-context.js';
import { runWithActor, actorFromGithubUser } from '../../../src/actor.js';
import { providerFromEnv } from '../../../src/oauth/provider.js';
import {
  readPersonalKey, readProjectKeys, pickProjectKey, recordConnectedProject,
} from '../../../src/oauth/ai-keys.js';
import { pickConnection, updateConnectionToken } from '../../../src/oauth/connectors.js';
import { driveCredsFromConnection } from '../../../src/oauth/connector-google.js';
import { baseUrlFrom } from '../../../src/base-url.js';
import { connectorAddressPage } from '../../../src/views/connect.js';
import { mcpUrl } from '../../../src/views/mcp-url.js';
import { readConfig } from '../../../src/storage.js';
import { managersOf, emailOfKey } from '../../../src/managers.js';
import { resolveGoogleMember } from '../../../src/oauth/member-access.js';
import { projectRepoToken, lentAccessBroken as lentAccessBrokenMarker } from '../../../src/oauth/repo-access.js';
import { primaryEmail } from '../../../src/oauth/github-identity.js';
import {
  isAgentToken, verifyAgentToken, touchAgent, readAgentKey, markAgentKeyFailed,
} from '../../../src/oauth/agent-tokens.js';
import { actorFromAgent } from '../../../src/agents.js';
import { kvGet, kvDelete, keys } from '../../../src/oauth/kv.js';
import { newRequestId, logConnectFailure } from '../../../src/oauth/connect-log.js';

/**
 * Hosted MCP endpoint.  POST /api/mcp/<owner>/<repo>
 *
 * Credential resolution, in priority order:
 *
 *   0. `Authorization: Bearer tctx_agent_…` — an unattended agent's token, issued
 *      by a manager on the settings page. It reads through the project's lent
 *      GitHub access, runs on its own key if a manager gave it one and on the
 *      primary manager's key otherwise, and no credential header is consulted
 *      for it. See src/agents.js.
 *
 *   1. `Authorization: Bearer <token>` — the OAuth path. The token was minted
 *      by our authorization server; we look it up to recover the user's
 *      GitHub token and their stored AI provider key. This is the only path
 *      claude.ai and other web clients will use.
 *
 *   2. `X-Github-Token` / `X-Anthropic-Api-Key` headers — for Claude's
 *      `static_headers` mode and for local development.
 *
 *   3. `?gh_token=&api_key=` query params — legacy, local development only.
 *      Disabled unless TEAMCTX_ALLOW_URL_TOKENS=1, because the MCP spec
 *      prohibits credentials in the query string and Claude ignores them.
 *
 * With no usable credential we return 401 plus a WWW-Authenticate header
 * pointing at this repo's protected resource metadata, which is what starts
 * the OAuth flow in the client.
 */
/**
 * Fall back to the key the manager shared with this project.
 *
 * Last in the chain on purpose. A key that arrived with *this* request — the
 * caller's own saved key, a header, a query param — is a deliberate choice
 * about whose quota is spent, and a standing project-wide fallback must never
 * quietly outrank it: doing so would bill the manager for work by someone who
 * brought their own key. The fallback only fills the gap where there was no
 * answer at all, which is the common case, because most people on a project
 * never set a key up and many never sign in to teamctx at all.
 *
 * Exported for tests: this precedence is invisible at runtime — the wrong order
 * still works, it just charges the wrong person.
 */
export async function withSharedKey({ apiKey, aiProvider, owner, repo }) {
  if (apiKey) return { apiKey, aiProvider, resolve: null };
  const projectKeys = await readProjectKeys(owner, repo);
  return {
    apiKey, aiProvider,
    // Worked out on first use, from the config the request's session has already
    // loaded: which key applies depends on who the primary manager is.
    resolve: () => primaryManagerKey({ projectKeys, config: readConfig() }),
  };
}

/**
 * The primary manager's project key, for a request that brought none.
 *
 * Exported for tests. The primary is `managerKey`, and a manager is identified by
 * email, so the key is looked up by that address. A project from before keys
 * were stored by email keeps running on its single shared record.
 */
export function primaryManagerKey({ projectKeys, config }) {
  const { primary } = managersOf(config || {});
  const picked = pickProjectKey({ projectKeys, primaryKey: primary });
  return picked ? { apiKey: picked.apiKey, provider: picked.provider } : null;
}

/**
 * The email address of the project's primary manager, for the shared-connection
 * fallback. `managersOf` yields a manager *key* (`git:<email>` or `github:<id>`),
 * but a connection is matched by address — so a key must be resolved, not passed
 * through. A `github:`-only key has no address here and yields null (no fallback),
 * which is safer than a key that can never match a stored connection.
 */
export function managerFallbackEmail(config) {
  return emailOfKey(managersOf(config || {}).primary || null);
}

export default async function handler(req, res) {
  // A person who was sent this address and opened it. It is meant for pasting
  // into an assistant, which speaks to it by POST, so say what it is and where
  // the project can be opened instead of answering with a line of JSON.
  if (req.method === 'GET' && /\btext\/html\b/.test(String(req.headers?.accept || ''))) {
    const owner = readParam(req, 'owner');
    const repo = readParam(req, 'repo');
    if (owner && repo) {
      const origin = baseUrlFrom(req);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(connectorAddressPage({
        address: mcpUrl({ origin, owner, repo }),
        projectUrl: `${origin}/project/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        project: `${owner}/${repo}`,
      }));
      return;
    }
  }
  if (req.method !== 'POST') {
    // This function is bundled separately from the one that serves
    // /oauth/status, so knowing that one is current says nothing about this one.
    // A GET answers which code is actually serving the connector — the commit
    // from the environment, and the link-returning tools read off the tool
    // definitions in the running module. It is why a missing field took three
    // rounds to place.
    res.statusCode = 405;
    res.setHeader('Allow', 'POST');
    res.end(JSON.stringify({
      error: 'method_not_allowed',
      message: 'MCP endpoint accepts POST only',
      build: {
        commit: process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT_SHA || null,
        branch: process.env.VERCEL_GIT_COMMIT_REF || null,
        viewLinks: TOOLS.filter(t => /viewUrl/.test(t.description || '')).map(t => t.name),
      },
    }));
    return;
  }

  // A short id for this connect attempt (#285). It joins the line a stuck member
  // can quote to the line in the log, and is tied to nothing personal. Set here,
  // for the POST path only: the benign GET-405 above is not a failed connect.
  req.teamctxReqId = newRequestId();

  const owner = readParam(req, 'owner');
  const repo = readParam(req, 'repo');
  if (!owner || !repo) {
    logConnectFailure({ step: 'POST /api/mcp', status: 400, code: 'bad_url', requestId: req.teamctxReqId });
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'bad_url', message: 'expected /api/mcp/<owner>/<repo>', request_id: req.teamctxReqId }));
    return;
  }

  let ghToken = null;
  let apiKey = null;
  let aiProvider = null;
  let actor = null;
  let googleUser = null;
  let agent = null;
  let signInAgain = null;
  // The verified email behind this request, for resolving the caller's cloud
  // connector connection (#248). Null for an agent, which has none of its own
  // and reads through the primary manager's connection like it does the key.
  let callerEmail = null;
  // True once the project's own lent credential is what will read and write.
  let onLentCredential = false;

  const bearer = readBearer(req);

  // 0 — an agent token
  if (bearer && isAgentToken(bearer)) {
    const record = await verifyAgentToken(bearer, { owner, repo });
    if (!record) {
      return unauthorized(req, res, owner, repo, 'The agent token is not valid for this project, or has been revoked');
    }
    const lentToken = await projectRepoToken(owner, repo);
    if (!lentToken) {
      return unauthorized(req, res, owner, repo,
        `${owner}/${repo} no longer lends GitHub access, which an agent reads the project through. `
        + 'A manager can lend it again on the settings page.');
    }
    ghToken = lentToken;
    onLentCredential = true;
    actor = actorFromAgent(record);
    agent = { id: record.id, name: record.name, dailyLimit: record.dailyLimit };
    try { await touchAgent(record.id); } catch { /* when it was last used is a courtesy */ }
  }

  // 1 — OAuth bearer token
  if (bearer && !agent) {
    const provider = providerFromEnv();
    if (!provider) return unauthorized(req, res, owner, repo, 'OAuth is not configured on this deployment');
    try {
      const auth = await provider.verifyAccessToken(bearer);
      // A token works only on the project it was issued for; a token with no
      // project of its own binds to the first one it is used on. Stops a token
      // minted for one repo from being replayed against another the user's
      // GitHub also reaches.
      const bound = await provider.enforceResource(bearer, mcpUrl({ origin: baseUrlFrom(req), owner, repo }));
      if (!bound.ok) {
        return unauthorized(req, res, owner, repo,
          bound.boundTo
            ? `This connection was authorized for a different project (${bound.boundTo}). Reconnect from ${owner}/${repo}.`
            : 'The access token is invalid or has expired',
          { invalidToken: true });
      }
      ghToken = auth.extra?.githubToken ?? null;
      // The identity behind the token. This is what contributions get attributed
      // to and what the manager gate compares against, instead of the shared
      // `config.me` sitting in the repo.
      actor = actorFromGithubUser(auth.extra?.githubUser);
      // By verified email first, so a key saved while signed in through Google is
      // found here too; the GitHub-id record from before is the fallback.
      const githubUser = auth.extra?.githubUser;
      if (githubUser?.email) callerEmail = String(githubUser.email).toLowerCase();
      const stored = githubUser?.id || githubUser?.email
        ? await readPersonalKey({ email: githubUser.email, githubId: githubUser.id })
        : null;
      apiKey = stored?.apiKey ?? null;
      // The settings page stores the provider alongside the key. Dropping it
      // meant an OpenAI key was handed to whatever provider the repo's config
      // named — usually Anthropic.
      aiProvider = stored?.provider ?? null;
      googleUser = auth.extra?.googleUser ?? null;
      // Only a connection that holds a GitHub token of its own can be told to sign
      // in again when GitHub stops accepting it; a Google sign-in reads through the
      // project's own credential, and that is a different thing to fix.
      if (ghToken) {
        const who = auth.extra?.githubUser?.login || 'a user';
        const since = Date.parse(auth.extra?.githubSignedInAt || '');
        signInAgain = async (out) => {
          // How old it was when GitHub refused it, which is what tells a token that
          // lapsed from one that was revoked or pushed out by newer sign-ins. Never
          // the token.
          console.warn(`teamctx: GitHub rejected the sign-in held for ${who} on ${owner}/${repo}, `
            + (Number.isNaN(since) ? 'signed in at a time that was not recorded' : `signed in ${Math.round((Date.now() - since) / 60000)} minutes ago`));
          // Revoke the whole sign-in, not just this access token: the GitHub
          // credential behind the family is dead, so its refresh token must stop
          // working too.
          await provider.revokeToken(null, { token: bearer });
          unauthorized(req, out, owner, repo, 'GitHub no longer accepts the sign-in this connection holds. Sign in again.', { invalidToken: true });
        };
      }
    } catch {
      return unauthorized(req, res, owner, repo, 'The access token is invalid or has expired');
    }

    // Signed in with Google: no GitHub account, so no token of their own. The
    // project's own credential serves them, but only once the roster confirms
    // the verified address belongs to a member of *this* project.
    if (!ghToken && googleUser) {
      try {
        const access = await resolveGoogleMember({ googleUser, owner, repo });
        ghToken = access.ghToken;
        onLentCredential = true;
        actor = access.actor;
        if (googleUser?.email) callerEmail = String(googleUser.email).toLowerCase();
        // Remembered against the address so the settings page can offer this
        // project — a Google account has no repository list. Only here, once the
        // roster has confirmed them: recorded at sign-in, any Google account
        // could name any project and have it listed as theirs.
        try { await recordConnectedProject({ email: googleUser.email, owner, repo }); } catch { /* best effort */ }
        // A Google sign-in never looked for a personal key before, because keys
        // were stored by GitHub id and a Google account has none.
        if (!apiKey) {
          const mine = await readPersonalKey({ email: googleUser.email });
          apiKey = mine?.apiKey ?? null;
          aiProvider = mine?.provider ?? null;
        }
      } catch (err) {
        return unauthorized(req, res, owner, repo, err.message, { reason: err.reason || 'member_check_failed' });
      }
    }
  }

  // 2 — request headers. Never for an agent: it reads through the lent access
  // and runs on the primary manager's key, nothing it brings.
  if (!agent) {
    if (!ghToken) ghToken = firstHeader(req, 'x-github-token');
    if (!apiKey) apiKey = firstHeader(req, 'x-anthropic-api-key') || firstHeader(req, 'x-api-key');
  }

  // 3 — query params (opt-in, local dev)
  if (!agent && process.env.TEAMCTX_ALLOW_URL_TOKENS === '1') {
    if (!ghToken) ghToken = readParam(req, 'gh_token');
    if (!apiKey) apiKey = readParam(req, 'api_key');
  }

  // 4 — the primary manager's project key, resolved on first use
  let resolveKey = null;
  let fallback = null;
  let onFallback = null;
  if (agent) {
    // An agent runs on the key a manager gave it, if any. If the provider
    // rejects that key, the call moves to the project key rather than the job
    // stopping — and the manager is shown the key stopped working.
    const own = await readAgentKey(agent.id);
    const projectKeys = await readProjectKeys(owner, repo);
    const projectKey = () => primaryManagerKey({ projectKeys, config: readConfig() });
    if (own) {
      apiKey = own.apiKey;
      aiProvider = own.provider || 'anthropic';
      fallback = projectKey;
      onFallback = () => { markAgentKeyFailed(agent.id).catch(() => {}); };
    } else {
      resolveKey = projectKey;
    }
  } else {
    ({ apiKey, aiProvider, resolve: resolveKey } = await withSharedKey({ apiKey, aiProvider, owner, repo }));
  }

  if (!ghToken) {
    return unauthorized(req, res, owner, repo, 'Authentication required');
  }

  // The lent credential is let through on the roster and manager gate read from
  // the default branch, so it works on the default branch and nowhere else: a
  // branch the caller names could carry a different roster, manager or review
  // policy than the one that let them in.
  const ref = onLentCredential ? null : (readParam(req, 'ref') || null);

  // How a server-side staleness check (#248) gets a credential for a linked
  // cloud file: the caller's own connection, or — as with the AI key — the
  // project's primary manager's as a fallback. Resolved on use (inside the
  // dispatch, where the session's config is loaded), and only for providers we
  // can connect on the web today. Returns connector-shaped creds and which
  // connection answered, or null when there is none to read the file with.
  const authFor = async ({ connector } = {}) => {
    if (connector !== 'gdrive') return null;
    // The fallback is matched by address; managerFallbackEmail resolves the
    // primary manager's key to one (or null), never the raw key pickConnection
    // could not match.
    const primaryEmail = managerFallbackEmail(readConfig());
    const conn = await pickConnection({ email: callerEmail, provider: connector, owner, repo, primaryEmail });
    if (!conn) return null;
    const creds = driveCredsFromConnection(conn);
    if (!creds?.ok) return null;
    // The connector may renew the access token while reading; save it back so the
    // next check reuses it rather than renewing again (#248). Write to whichever
    // account answered — the caller's own, or the shared primary manager's.
    const ownerEmail = conn.via === 'own' ? callerEmail : primaryEmail;
    const before = creds.accessToken;
    const persist = async () => {
      if (!ownerEmail || !creds.accessToken || creds.accessToken === before) return;
      if (!Number.isFinite(creds.expiresAt)) return;
      try {
        await updateConnectionToken({
          email: ownerEmail, provider: connector,
          accessToken: creds.accessToken, expiresAt: new Date(creds.expiresAt).toISOString(),
        });
      } catch { /* a renewed token not saved only costs the next check a renewal */ }
    };
    return { creds, via: conn.via, persist };
  };

  // The deployment's own address, carried through so the handlers can hand out
  // a connector URL for a project that never recorded one. Every hosted request
  // arrives at the host it would name, so asking the config for it was asking
  // the wrong place — and a project created through the web flow has nothing
  // there, which made "invite someone" fail on every one of them.
  const projectContext = {
    __backend: 'github', owner, repo, ref, ghToken, baseUrl: baseUrl(req),
    // How a link-output staleness check reads the file server-side (#248).
    authFor,
    // get_status asks this only when it runs, so the common tool call pays no
    // extra store read: true when the project's lent GitHub credential has been
    // recorded as lapsed (#364).
    lentAccessBroken: async () => !!(await lentAccessBrokenMarker(owner, repo)),
    // What holds an agent to its tools — see mcp/server.js.
    ...(agent ? { agent } : {}),
    // Taken out again by handleMcpHttp before the server is built.
    ...(signInAgain ? { signInAgain } : {}),
  };

  // Header-token mode (local dev, `static_headers`) carries no identity, so it
  // is resolved lazily: a GitHub round trip that most tool calls never need, run
  // at most once per request and only if something asks who the caller is.
  const actorSeed = actor || (() => githubUserFromToken(ghToken).then(actorFromGithubUser));

  const dispatch = () => runWithActor(actorSeed, () => handleMcpHttp(req, res, projectContext));
  if (apiKey || resolveKey) await runWithAiKey(apiKey, dispatch, aiProvider, resolveKey, { fallback, onFallback });
  else await dispatch();
}

async function githubUserFromToken(ghToken) {
  try {
    const r = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${ghToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!r.ok) return null;
    const u = await r.json();
    return {
      id: String(u.id), login: u.login, name: u.name ?? null,
      email: u.email ? String(u.email).toLowerCase() : await primaryEmail(ghToken),
    };
  } catch {
    return null;   // fall through to config.me
  }
}

/**
 * A 401 here is what kicks off OAuth in the client, so the WWW-Authenticate
 * header has to be exactly right: Claude does not honour it on a 200, and the
 * `resource` in the metadata document must match this URL including its path.
 */
function unauthorized(req, res, owner, repo, description, { invalidToken = false, reason = null } = {}) {
  const base = baseUrl(req);
  const prm = `${base}/.well-known/oauth-protected-resource/api/mcp/${owner}/${repo}`;
  const requestId = req?.teamctxReqId || null;
  // A 401 here is a failed connect worth a log line (#285): the reason distinguishes
  // a missing credential from one that was presented and refused (`invalid_token`),
  // which is exactly what told the stale-token case apart. Never the token itself.
  logConnectFailure({ step: 'POST /api/mcp', status: 401, code: invalidToken ? 'invalid_token' : 'unauthorized', reason, requestId });
  res.statusCode = 401;
  // `invalid_token` says the credential was presented and refused, as opposed to
  // missing, which is what sends a client to refresh and then to sign in again.
  res.setHeader('WWW-Authenticate',
    `Bearer realm="teamctx"${invalidToken ? ', error="invalid_token"' : ''}, resource_metadata="${prm}", scope="mcp:tools"`);
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({
    error: 'unauthorized',
    error_description: description,
    resource_metadata: prm,
    ...(requestId ? { request_id: requestId } : {}),
  }));
}

function baseUrl(req) {
  // See src/base-url.js. This one matters most: its result is what a tool result
  // hands an assistant as a link for somebody to click.
  return baseUrlFrom({
    host: firstHeader(req, 'x-forwarded-host') || firstHeader(req, 'host'),
    proto: firstHeader(req, 'x-forwarded-proto'),
  });
}

function firstHeader(req, name) {
  const v = req.headers?.[name];
  return Array.isArray(v) ? v[0] : (v || null);
}

function readParam(req, name) {
  const v = req.query?.[name];
  if (Array.isArray(v)) return v[0];
  return v || undefined;
}

function readBearer(req) {
  const raw = firstHeader(req, 'authorization');
  if (!raw) return null;
  const m = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return m ? m[1] : null;
}
