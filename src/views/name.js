/**
 * The "what should we call you?" page, shown once at sign-up before consent and
 * before any code is issued, to a person who has not chosen a name yet.
 *
 * The answer becomes their name everywhere they are named — task owner,
 * contribution author, history, new commits — so nothing has to fall back to an
 * email address. It is optional: skipping leaves the name derived as before
 * (and never a full address).
 */

const escape = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function namePage({ identity, nToken, suggestion }) {
  const placeholder = suggestion ? escape(suggestion) : 'e.g. Priya Nair';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>What should we call you?</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 30rem; margin: 10vh auto; padding: 0 1rem; }
  .card { border: 1px solid #8884; border-radius: 12px; padding: 1.5rem; }
  h1 { font-size: 1.25rem; margin: 0 0 .5rem; }
  p { margin: .5rem 0; }
  .hint { color: #8a8a8a; font-size: .9rem; }
  input[type=text] { font: inherit; width: 100%; box-sizing: border-box; padding: .6rem .75rem; border-radius: 8px; border: 1px solid #8884; margin-top: .75rem; }
  .row { display: flex; gap: .75rem; margin-top: 1.25rem; }
  button { font: inherit; padding: .6rem 1rem; border-radius: 8px; border: 1px solid #8884; cursor: pointer; flex: 1; }
  .save { background: #2563eb; color: #fff; border-color: #2563eb; }
  /* Save is first in the DOM so pressing Enter in the field submits Save, not
     Skip (implicit submission picks the first submit button in tree order);
     the order rules below keep Skip on the left visually. */
  .skip { order: 1; }
  .save { order: 2; }
  form { display: contents; }
</style>
</head>
<body>
  <div class="card">
    <h1>What should we call you?</h1>
    <p>The name shown on your work. Change it anytime.</p>
    <form method="POST" action="/oauth/name">
      <input type="hidden" name="n" value="${escape(nToken)}">
      <input type="text" name="name" autofocus autocomplete="name" maxlength="80" placeholder="${placeholder}" aria-label="Your name">
      <div class="row">
        <button type="submit" name="decision" value="save" class="save">Save</button>
        <button type="submit" name="decision" value="skip" class="skip">Skip</button>
      </div>
    </form>
  </div>
</body>
</html>`;
}
