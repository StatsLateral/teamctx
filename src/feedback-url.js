/**
 * Build the prefilled GitHub "new feature request" link for the send_feedback
 * MCP tool (#378).
 *
 * teamctx files nothing itself: the tool hands back this link, the user reads
 * it, edits it and presses Submit on GitHub. So all that is left for us is to
 * assemble a URL — no GitHub token, no App permission, nothing held server-side.
 *
 * `feature_request.yml` is a GitHub *issue form*, so its fields are prefilled by
 * their element id (problem, solution, …), not by a `body` parameter — `body`
 * only works for plain-markdown templates and is ignored by a form. The user's
 * idea goes into `problem`, the first and required field; they fill the rest
 * (solution, build-vs-borrow) on GitHub before it will let them submit.
 *
 * The title and body are clipped and URL-encoded: a prefill is a starting point
 * the user edits, not a place to paste an essay. The whole link is also held
 * under a hard length ceiling — percent-encoding can multiply a multi-byte
 * character several times over, and a URL past GitHub's limit loses the prefill
 * (or the link) altogether — by trimming the problem text until it fits.
 */

export const FEEDBACK_REPO = 'StatsLateral/teamctx';
export const FEEDBACK_TEMPLATE = 'feature_request.yml';
export const FEEDBACK_TITLE_MAX = 120;
export const FEEDBACK_BODY_MAX = 1500;
export const FEEDBACK_MAX_URL = 6000;

/** Trim, then clip to `max` characters, marking where it was cut. */
function clip(value, max) {
  const text = String(value ?? '').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * The prefilled feature-request URL for `{ title, description }`. An empty title
 * or description is simply left off, so the user fills it in on GitHub.
 */
export function featureRequestUrl({ title, description } = {}) {
  const base = `https://github.com/${FEEDBACK_REPO}/issues/new`;
  const title_ = clip(title, FEEDBACK_TITLE_MAX);
  const build = (problem) => {
    const params = new URLSearchParams({ template: FEEDBACK_TEMPLATE });
    if (title_) params.set('title', title_);
    if (problem) params.set('problem', problem);
    return `${base}?${params.toString()}`;
  };

  let problem = clip(description, FEEDBACK_BODY_MAX);
  let url = build(problem);
  // Shrink the problem text until the encoded link fits. Each non-ASCII
  // character can encode to as many as nine characters, so trim by roughly the
  // overflow at that worst case, always at least one character, and re-mark.
  while (url.length > FEEDBACK_MAX_URL && problem) {
    const drop = Math.max(1, Math.ceil((url.length - FEEDBACK_MAX_URL) / 9));
    const kept = problem.slice(0, Math.max(0, problem.length - drop - 1)).trimEnd();
    problem = kept ? `${kept}…` : '';
    url = build(problem);
  }
  return url;
}
