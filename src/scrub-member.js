/**
 * Take a removed member's email address out of the project.
 *
 * Removing someone from the roster deletes their entry, but their address can
 * linger elsewhere: as the `git:<email>` key recorded against work they owned
 * or added, and — for a member added before a real name was given — as a
 * display name that is the address itself (issue #357). A name is fine to keep
 * for attribution; an address is personal data and should not outlive the
 * membership.
 *
 * The scrub rewrites, over the project's own config and its workstream and
 * project trees (where task owners and governed records live):
 *   - every `git:<email>` key          -> an opaque, non-reversible key
 *   - every string that is the address  -> a neutral display name
 *
 * It is deliberately a deep rewrite rather than a field-by-field one: identity
 * is recorded in many nested shapes (owner/ownerKey, addedBy, archivedBy,
 * statusLog entries, output and record authors), and a deep pass cannot miss a
 * shape it was not told about. Attribution survives because every one of a
 * person's records maps to the same opaque key, derived only from their
 * address, which cannot be read back from it.
 *
 * The compiled markdown is scrubbed too. It is committed alongside the JSON and
 * is what a reader actually sees, and `commitContext` only `git add`s what is on
 * disk — it does not re-render — so a tree write alone would leave the address
 * standing in `context/project.md`, `context/workstreams/*.md` and the role
 * files, all of which render owners and authors. The address is rewritten out of
 * that rendered text directly, rather than recompiled, so the scrub needs no AI
 * call and no project/contribution context.
 *
 * Out of scope here, and left for a follow-up: the contributions queue
 * (`contributions.jsonl`), the change log, and per-output author records, which
 * have no whole-file writer yet. Git history is immutable on a shared branch
 * and cannot be rewritten at all; the caller tells the manager so.
 */
import crypto from 'node:crypto';
import {
  readConfig, writeConfig, readTree, writeTree, listWorkstreamIds,
  readTreeMd, writeTreeMd, readRoleFile, writeRoleFile,
} from './storage.js';
import { NEUTRAL_NAME } from './actor.js';

/**
 * A stable, non-reversible stand-in for `git:<email>`.
 *
 * Derived only from the address, so all of one person's records still group
 * together; a one-way hash, so the address cannot be recovered from it.
 */
export function opaqueKey(email) {
  const addr = String(email ?? '').trim().toLowerCase();
  const digest = crypto.createHash('sha256').update(addr).digest('hex');
  return `removed:${digest.slice(0, 16)}`;
}

/**
 * Rewrite the address out of rendered text (markdown). `git:<email>` is
 * replaced first so it becomes the opaque key rather than `git:a teammate`.
 */
function scrubText(text, ctx) {
  const esc = ctx.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const next = text
    .replace(new RegExp(`git:${esc}`, 'gi'), ctx.key)
    .replace(new RegExp(esc, 'gi'), ctx.name);
  if (next !== text) ctx.stats.n++;
  return next;
}

/** Deep-rewrite every string in `value`; `ctx.stats.n` counts the rewrites. */
function scrubValue(value, ctx) {
  if (typeof value === 'string') {
    const low = value.toLowerCase();
    if (low === `git:${ctx.email}`) { ctx.stats.n++; return ctx.key; }
    if (low === ctx.email) { ctx.stats.n++; return ctx.name; }
    return value;
  }
  if (Array.isArray(value)) return value.map(v => scrubValue(v, ctx));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubValue(v, ctx);
    return out;
  }
  return value;
}

/**
 * Scrub `email` from the project's config and trees. Returns what changed:
 * `{ scrubbed, files, opaqueKey }`. A no-op (and no writes) when `email` is
 * empty or the address appears nowhere.
 */
export function scrubMemberFromProject({ teamctxDir, email } = {}) {
  const addr = String(email ?? '').trim().toLowerCase();
  if (!addr) return { scrubbed: 0, files: [], opaqueKey: null };

  const key = opaqueKey(addr);
  const ctx = { email: addr, key, name: NEUTRAL_NAME, stats: { n: 0 } };
  const files = [];

  const config = readConfig(teamctxDir);
  const nextConfig = scrubValue(config, ctx);
  if (JSON.stringify(nextConfig) !== JSON.stringify(config)) {
    writeConfig(nextConfig, teamctxDir);
    files.push('config');
  }

  const targets = [null, ...listWorkstreamIds(teamctxDir)];
  for (const target of targets) {
    const tree = readTree(target, teamctxDir);
    if (!tree) continue;
    const next = scrubValue(tree, ctx);
    if (JSON.stringify(next) !== JSON.stringify(tree)) {
      writeTree(target, next, teamctxDir);
      files.push(target || 'project');
    }
  }

  // The compiled markdown that is committed alongside the trees.
  for (const target of targets) {
    const md = readTreeMd(target, teamctxDir);
    if (typeof md !== 'string' || !md) continue;
    const next = scrubText(md, ctx);
    if (next !== md) { writeTreeMd(target, next, teamctxDir); files.push(`md:${target || 'project'}`); }
  }
  for (const role of (config.roles || [])) {
    const slug = role?.slug;
    if (!slug) continue;
    const md = readRoleFile(slug, teamctxDir);
    if (typeof md !== 'string' || !md) continue;
    const next = scrubText(md, ctx);
    if (next !== md) { writeRoleFile(slug, next, teamctxDir); files.push(`role:${slug}`); }
  }

  return { scrubbed: ctx.stats.n, files, opaqueKey: key };
}
