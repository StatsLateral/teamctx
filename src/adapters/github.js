/**
 * GitHub-backed storage session for hosted MCP.
 *
 * Model: prefetch + in-memory buffer + atomic batch commit.
 *
 *   1. Construct with { owner, repo, ref?, ghToken }.
 *   2. `await session.prefetch()` — loads every file under `.teamctx/` in
 *      the repo via the Git Trees API (recursive), then reads each blob.
 *      Stored in `session.files: Map<path, {content, sha}>`.
 *   3. Callers `read(path)` / `write(path, content)` / `del(path)`
 *      synchronously against the in-memory buffer. Writes are staged in
 *      `session.changes` — the source of truth for the commit.
 *   4. `await session.commit(message)` — builds a new tree from the
 *      current buffer state, creates a commit that points at that tree
 *      with the fetched HEAD as parent, and fast-forwards the ref.
 *      All buffered writes land as ONE git commit. Matches local
 *      `git add -A && git commit -m ...` behavior exactly.
 *
 * The dispatch layer in src/storage.js is what routes filesystem-style
 * calls (`readConfig(dir)` etc.) to a session when the current async
 * context has one; see src/session-context.js.
 */

const API = 'https://api.github.com';
const CONTEXT_ROOT = '.teamctx';
const CHANGES_DIR = `${CONTEXT_ROOT}/changes/`;
/**
 * The bytes of a file output live at `.teamctx/outputs/<task>/files/<name>`
 * (#244). They are binary and can be large, so they are never downloaded up
 * front with the context: decoding one as UTF-8 would corrupt it, and a page
 * load does not need it. They are listed (so the tree still carries them) and
 * fetched by their own bytes only when someone downloads them (`readBytes`).
 */
const OUTPUT_FILE_BLOB = /^\.teamctx\/outputs\/[^/]+\/files\//;
/**
 * Change-log files newer than this are downloaded up front; older ones only
 * when a reader asks for them (#206). Every other file is always downloaded.
 */
const RECENT_CHANGE_DAYS = 30;
const changeStamp = (ms) => new Date(ms).toISOString().replace(/[:.]/g, '');

export function isGithubCtx(dir) {
  return typeof dir === 'object' && dir !== null && dir.__backend === 'github';
}

/**
 * Turns a human-typed project name into a GitHub-valid repo name. Never
 * empty — an all-punctuation or blank name still needs somewhere to land.
 */
export function slugifyProjectName(name) {
  const slug = String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'project';
}

/** Orgs the token's owner belongs to, for the "where should this repo live" picker. */
export async function listUserOrgs(token) {
  const res = await fetch(`${API}/user/orgs`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (!res.ok) throw new Error(`github: could not list orgs (${res.status})`);
  const body = await res.json();
  return body.map(o => ({ login: o.login }));
}

/**
 * Creates a private repo with an initial commit — `auto_init` is required so
 * the repo has a real default branch for GithubSession.commit() to build the
 * .teamctx/ commit on top of; a zero-commit repo has no ref to resolve.
 */
/**
 * A repository name like the one asked for, that is actually free.
 *
 * A name collision is the most reachable failure in new-project onboarding —
 * retrying the same name after any error is simply what people do — and
 * relaying GitHub's API wording leaves a non-technical manager at a dead end
 * with nothing to click. Offering a name that works turns it into a choice.
 *
 * Returns null rather than throwing: this runs while already handling an error,
 * and a failed suggestion must not replace a bad message with a worse one.
 */
export async function suggestAvailableName(token, { name, owner, tries = 5 } = {}) {
  if (!name || !owner) return null;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  for (let n = 2; n < 2 + tries; n++) {
    const candidate = `${name}-${n}`;
    try {
      const res = await fetch(`${API}/repos/${owner}/${candidate}`, { headers });
      // 404 is the answer we want: nothing there, so the name is free. Anything
      // else — including a rate limit — means we cannot say it is, so move on.
      if (res.status === 404) return candidate;
      if (res.status !== 200) return null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Repositories this token can push to, most recently active first.
 *
 * The share and lend forms asked for `owner/repo` as free text, which means
 * remembering the exact spelling of something you already picked once — and
 * getting it wrong stores a setting against a project that does not exist,
 * which fails silently later rather than at the point of the mistake.
 *
 * Returns [] rather than throwing: this only ever fills a dropdown, and a
 * failed listing should leave the field usable, not break the page.
 */
export async function listPushableRepos(token, { limit = 100 } = {}) {
  try {
    const res = await fetch(
      `${API}/user/repos?per_page=${limit}&sort=pushed&affiliation=owner,collaborator,organization_member`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      },
    );
    if (!res.ok) return [];
    const body = await res.json();
    if (!Array.isArray(body)) return [];
    // Only what they can actually write to. Listing a repo they can read and
    // not push to offers a choice that will be refused a click later.
    return body
      .filter(r => r?.permissions?.push && r?.full_name)
      .map(r => ({ fullName: r.full_name, private: !!r.private }));
  } catch {
    return [];
  }
}

/**
 * Does this repository still exist, as far as this token can tell, and what is it
 * called now?
 *
 *   { state: 'exists', fullName }  GitHub returned it. A rename or a transfer is
 *                                  followed to its new home, so `fullName` is
 *                                  its current `owner/repo`, which may not be
 *                                  the name asked for.
 *   { state: 'gone' }              GitHub said 404: deleted, or never visible to
 *                                  this token (a private repository answers 404 to
 *                                  somebody it will not show it to).
 *   { state: 'unknown' }           anything else: a rate limit, a revoked token, an
 *                                  outage, no network.
 *
 * Only a definite 404 is 'gone'. A failure to ask is never taken as an answer, so
 * a project is never hidden because GitHub was slow.
 */
export async function repoExistence(token, owner, repo, { fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(`${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (res.status === 200) {
      const body = await res.json().catch(() => null);
      return { state: 'exists', fullName: typeof body?.full_name === 'string' ? body.full_name : null };
    }
    if (res.status === 404) return { state: 'gone' };
    return { state: 'unknown' };
  } catch {
    return { state: 'unknown' };
  }
}

export async function createRepo(token, { name, org, description = '' }) {
  const url = org ? `${API}/orgs/${org}/repos` : `${API}/user/repos`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name, description, private: true, auto_init: true }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 422) {
    const err = new Error(body.message || `github: repo "${name}" already exists`);
    err.code = 'REPO_EXISTS';
    throw err;
  }
  if (res.status === 403) {
    const err = new Error(body.message || `github: not allowed to create a repo in ${org || 'your account'}`);
    err.code = 'REPO_FORBIDDEN';
    throw err;
  }
  if (!res.ok) {
    throw new Error(`github: repo creation failed (${res.status}): ${JSON.stringify(body).slice(0, 400)}`);
  }
  return { owner: body.owner.login, repo: body.name };
}

export class GithubSession {
  constructor({ owner, repo, ref, ghToken }) {
    if (!owner || !repo) throw new Error('GithubSession requires owner + repo');
    if (!ghToken) throw new Error('GithubSession requires ghToken');
    this.owner = owner;
    this.repo = repo;
    this.ref = ref || null;         // resolved on prefetch when null
    this.ghToken = ghToken;
    /** @type {Map<string, {content: string, sha: string}>} */
    this.files = new Map();
    /** Staged writes/deletes keyed by path. `null` value = delete. */
    this.changes = new Map();
    /**
     * Older change-log files, listed but not downloaded: path → blob sha.
     * Fetched by `loadPaths` when a reader wants them. Kept in the tree by
     * `base_tree` on commit, like every file this request did not touch.
     */
    this.unloaded = new Map();
    this.baseCommitSha = null;      // parent for the flush commit
    this.baseTreeSha = null;
    this.prefetched = false;
  }

  async #ghFetch(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: {
        Authorization: `Bearer ${this.ghToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(opts.headers || {}),
      },
    });
    const refConflict = res.status === 422 && opts.method === 'PATCH' && url.includes('/git/refs/');
    if (!res.ok && res.status !== 404 && res.status !== 409 && !refConflict) {
      const body = await res.text().catch(() => '');
      throw new Error(`github ${opts.method || 'GET'} ${url} → ${res.status}: ${body.slice(0, 400)}`);
    }
    return res;
  }

  async #getDefaultBranch() {
    const res = await this.#ghFetch(`${API}/repos/${this.owner}/${this.repo}`);
    if (res.status === 404) {
      // The message is for the CLI and the logs; the web layer remaps it into
      // plain copy (and never shows "PAT") by recognising this code, so the
      // wording can change without breaking that mapping. See #342.
      const err = new Error(`github: repo ${this.owner}/${this.repo} not found (or PAT lacks access)`);
      err.code = 'GITHUB_REPO_404';
      err.status = 404;
      throw err;
    }
    const body = await res.json();
    return body.default_branch;
  }

  async prefetch() {
    if (this.prefetched) return;

    if (!this.ref) this.ref = await this.#getDefaultBranch();

    // 1. Resolve the ref's HEAD commit + tree sha.
    const refRes = await this.#ghFetch(
      `${API}/repos/${this.owner}/${this.repo}/git/refs/heads/${encodeURIComponent(this.ref)}`,
    );
    if (refRes.status === 404) {
      // Empty repo or unknown branch — no baseline; nothing to prefetch.
      this.prefetched = true;
      return;
    }
    const refBody = await refRes.json();
    this.baseCommitSha = refBody.object.sha;
    const commitRes = await this.#ghFetch(
      `${API}/repos/${this.owner}/${this.repo}/git/commits/${this.baseCommitSha}`,
    );
    const commitBody = await commitRes.json();
    this.baseTreeSha = commitBody.tree.sha;

    // 2. Recursive tree listing — one API call, returns every blob path.
    const treeRes = await this.#ghFetch(
      `${API}/repos/${this.owner}/${this.repo}/git/trees/${this.baseTreeSha}?recursive=1`,
    );
    const treeBody = await treeRes.json();
    const entries = (treeBody.tree || []).filter(
      e => e.type === 'blob' && e.path.startsWith(`${CONTEXT_ROOT}/`),
    );

    // 3. Fetch each blob's content in parallel, except older change-log files:
    // one call per file, and a busy project's log grows by thousands a year,
    // so downloading it all on every request does not last. The time leads the
    // file name, so this is decided from the listing alone.
    const cutoff = changeStamp(Date.now() - RECENT_CHANGE_DAYS * 24 * 60 * 60 * 1000);
    const old = (e) => e.path.startsWith(CHANGES_DIR) && e.path.slice(CHANGES_DIR.length, CHANGES_DIR.length + cutoff.length) < cutoff;
    // Output file bytes are binary and fetched on demand, never decoded here.
    const deferred = (e) => old(e) || OUTPUT_FILE_BLOB.test(e.path);
    for (const e of entries) if (deferred(e)) this.unloaded.set(e.path, e.sha);
    await Promise.all(entries.filter(e => !deferred(e)).map(e => this.#fetchBlob(e.path, e.sha)));

    this.prefetched = true;
  }

  async #fetchBlob(path, sha) {
    const blobRes = await this.#ghFetch(
      `${API}/repos/${this.owner}/${this.repo}/git/blobs/${sha}`,
    );
    const blob = await blobRes.json();
    const content = blob.encoding === 'base64'
      ? Buffer.from(blob.content, 'base64').toString('utf8')
      : String(blob.content || '');
    this.files.set(path, { content, sha });
  }

  /** Download listed files that were left out up front (see `prefetch`). */
  async loadPaths(paths) {
    const wanted = [...new Set(paths)].filter(p => this.unloaded.has(p));
    await Promise.all(wanted.map(async (p) => {
      await this.#fetchBlob(p, this.unloaded.get(p));
      this.unloaded.delete(p);
    }));
  }

  // ---- Synchronous read/write against the in-memory buffer ----

  read(path) {
    if (this.changes.has(path)) {
      const staged = this.changes.get(path);
      return staged === null ? null : { content: staged, sha: null };
    }
    return this.files.get(path) || null;
  }

  write(path, content) {
    this.changes.set(path, String(content));
  }

  /**
   * Stage raw bytes for a file, kept as a Buffer so `commit` base64-encodes them
   * as they are, not through UTF-8 (which would corrupt anything non-text).
   */
  writeBytes(path, bytes) {
    if (!(bytes instanceof Uint8Array)) throw new Error('writeBytes requires a Uint8Array');
    this.changes.set(path, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  }

  /**
   * The raw bytes of a file, as a Buffer, or `null` if it is not there. Reads a
   * staged write first, then fetches the committed blob by its sha and decodes
   * the base64 straight to bytes — never the UTF-8 round-trip `read` does. For
   * the download route, so an output file never has to be prefetched.
   */
  async readBytes(path) {
    if (this.changes.has(path)) {
      const staged = this.changes.get(path);
      if (staged === null) return null;
      return Buffer.isBuffer(staged) ? staged : Buffer.from(String(staged), 'utf8');
    }
    const sha = this.unloaded.get(path) ?? this.files.get(path)?.sha;
    if (!sha) return null;
    const res = await this.#ghFetch(`${API}/repos/${this.owner}/${this.repo}/git/blobs/${sha}`);
    if (res.status === 404) return null;
    const blob = await res.json();
    return blob.encoding === 'base64'
      ? Buffer.from(blob.content, 'base64')
      : Buffer.from(String(blob.content || ''), 'utf8');
  }

  del(path) {
    // A path the repository does not have is not a deletion: GitHub refuses a
    // tree entry that deletes it (422 BadObjectState), and the whole commit
    // fails with it — removing a task that was never compiled did exactly that.
    // Anything staged for it this session is simply dropped.
    if (!this.files.has(path)) { this.changes.delete(path); return; }
    this.changes.set(path, null);
  }

  listDir(dirPath) {
    const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
    const names = new Set();
    for (const p of this.files.keys()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes('/')) continue;         // subdir, not direct child
      if (!this.changes.has(p) || this.changes.get(p) !== null) names.add(rest);
    }
    // Listed, not yet downloaded: still there, so still named.
    for (const p of this.unloaded.keys()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (!rest.includes('/') && this.changes.get(p) !== null) names.add(rest);
    }
    for (const [p, v] of this.changes) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes('/')) continue;
      if (v === null) names.delete(rest);
      else names.add(rest);
    }
    return [...names].sort();
  }

  hasStagedChanges() {
    return this.changes.size > 0;
  }

  // ---- Batch commit via the Git Data API ----

  /**
   * `author` names the person the change is *from*; the token supplies the
   * committer. Git has always separated the two, and the Git Data API exposes
   * both — which is what lets a write made on one credential still be recorded
   * against whoever actually made it.
   *
   * Without it every hosted commit is attributed to the token holder, so a
   * team sharing one project would show one contributor in `git log`.
   */
  async commit(message, { author } = {}) {
    if (this.changes.size === 0) return { committed: false };
    if (!this.prefetched) throw new Error('GithubSession.commit called before prefetch');

    // 1. Create blobs for every new/changed file.
    const blobEntries = [];
    for (const [path, content] of this.changes) {
      if (content === null) {
        blobEntries.push({ path, mode: '100644', type: 'blob', sha: null });
        continue;
      }
      // A Buffer (staged by writeBytes) is encoded as its own bytes; text goes
      // through UTF-8. Either way the blob is sent base64, as the API wants.
      const base64 = Buffer.isBuffer(content)
        ? content.toString('base64')
        : Buffer.from(content, 'utf8').toString('base64');
      const blobRes = await this.#ghFetch(`${API}/repos/${this.owner}/${this.repo}/git/blobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: base64, encoding: 'base64' }),
      });
      const blob = await blobRes.json();
      blobEntries.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
    }

    // 2. Create a new tree based on the current baseTreeSha with the deltas.
    const treeRes = await this.#ghFetch(`${API}/repos/${this.owner}/${this.repo}/git/trees`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        base_tree: this.baseTreeSha || undefined,
        tree: blobEntries,
      }),
    });
    const tree = await treeRes.json();
    if (!tree.sha) throw new Error(`github: tree creation failed: ${JSON.stringify(tree).slice(0, 400)}`);

    // 3. Create the commit that points at the new tree.
    const commitRes = await this.#ghFetch(`${API}/repos/${this.owner}/${this.repo}/git/commits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        tree: tree.sha,
        parents: this.baseCommitSha ? [this.baseCommitSha] : [],
        // Omitted rather than guessed when unknown: GitHub then attributes to
        // the token, which is at least true.
        ...(author?.name && author?.email
          ? { author: { name: author.name, email: author.email, date: new Date().toISOString() } }
          : {}),
      }),
    });
    const commit = await commitRes.json();
    if (!commit.sha) throw new Error(`github: commit creation failed: ${JSON.stringify(commit).slice(0, 400)}`);

    // 4. Fast-forward the ref. On 422 (non-fast-forward: someone else pushed
    //    since our prefetch) refetch base and retry once — same protection
    //    the fs `commitContext` gets from git itself.
    const refUrl = `${API}/repos/${this.owner}/${this.repo}/git/refs/heads/${encodeURIComponent(this.ref)}`;
    const patchBody = JSON.stringify({ sha: commit.sha });
    const patchRes = await this.#ghFetch(refUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: patchBody,
    });

    if (patchRes.status === 422 || patchRes.status === 409) {
      // A counter allocation cannot be replayed over a newer project: another
      // request may have issued the same numbers.
      const configPath = '.teamctx/config.json';
      if (this.changes.has(configPath)) {
        const before = JSON.parse(this.files.get(configPath)?.content || '{}');
        const after = JSON.parse(this.changes.get(configPath) || '{}');
        // Whether the counters *moved*, not whether the project has any. Every
        // write that touches config.json stages it — `member_add`, `config_set`,
        // `role_add`, `set_review_policy` — and a project that has numbered
        // anything has counters. Testing for their presence therefore refused
        // the one safe refresh-and-retry on any of those, and said "while
        // assigning numbers" about a request that assigned none.
        if (JSON.stringify(before.nextKey) !== JSON.stringify(after.nextKey)) {
          throw new Error('The project changed while assigning numbers. Nothing from this request was committed. Retry the operation to use the latest project.');
        }
      }
      // Someone else pushed. Refresh base, rebuild, retry once.
      const refRes = await this.#ghFetch(refUrl);
      const refBody = await refRes.json();
      this.baseCommitSha = refBody.object.sha;
      const commitBody = await (await this.#ghFetch(
        `${API}/repos/${this.owner}/${this.repo}/git/commits/${this.baseCommitSha}`,
      )).json();
      this.baseTreeSha = commitBody.tree.sha;
      // Not re-uploading blobs (they're content-addressed and reusable) —
      // just build a new tree + commit on top of the fresh base.
      const retryTreeRes = await this.#ghFetch(`${API}/repos/${this.owner}/${this.repo}/git/trees`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_tree: this.baseTreeSha, tree: blobEntries }),
      });
      const retryTree = await retryTreeRes.json();
      const retryCommitRes = await this.#ghFetch(`${API}/repos/${this.owner}/${this.repo}/git/commits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, tree: retryTree.sha, parents: [this.baseCommitSha] }),
      });
      const retryCommit = await retryCommitRes.json();
      const retryPatchRes = await this.#ghFetch(refUrl, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha: retryCommit.sha }),
      });
      if (!retryPatchRes.ok) {
        const t = await retryPatchRes.text().catch(() => '');
        throw new Error(`github: ref update failed after retry: ${retryPatchRes.status} ${t.slice(0, 400)}`);
      }
      this.#applyChangesToBaseline(retryCommit.sha, retryTree.sha, blobEntries);
      return { committed: true, sha: retryCommit.sha };
    }

    if (!patchRes.ok) {
      const t = await patchRes.text().catch(() => '');
      throw new Error(`github: ref update failed: ${patchRes.status} ${t.slice(0, 400)}`);
    }

    this.#applyChangesToBaseline(commit.sha, tree.sha, blobEntries);
    return { committed: true, sha: commit.sha };
  }

  #applyChangesToBaseline(newCommitSha, newTreeSha, blobEntries) {
    // Advance the session's baseline so subsequent writes in the same
    // session (rare, but possible) stack on this commit rather than the
    // pre-flush one.
    this.baseCommitSha = newCommitSha;
    this.baseTreeSha = newTreeSha;
    for (const entry of blobEntries) {
      if (entry.sha === null) {
        this.files.delete(entry.path);
      } else {
        const staged = this.changes.get(entry.path);
        this.files.set(entry.path, { content: staged, sha: entry.sha });
      }
    }
    this.changes.clear();
  }
}
