import { esc, navBar, shell } from './theme.js';

/**
 * Your profile — just the name you are shown by, on its own small page off the
 * nav rather than inside the dense settings page. Kept against the person, not
 * any one project, so it follows them everywhere; a project manager's roster
 * name still wins for that project. Empty clears it back to the derived name
 * (never a full address).
 */
export const profilePage = ({ user, chosenName = '', saved = false }) => shell('Your profile', `
${navBar({ user, current: '/me' })}
<h1>Your profile</h1>
${saved ? '<div class="ok">Saved.</div>' : ''}
<section class="card">
<h2>Your name</h2>
<p class="muted">The name shown on your tasks, contributions and the project
history — across every project. A project's manager can still set a different
name for you on their roster.</p>
<form method="POST" action="/me">
  <label for="displayName">Your name</label>
  <input id="displayName" name="name" type="text" maxlength="80" autocomplete="name"
    value="${esc(chosenName)}" placeholder="e.g. Priya Nair" autofocus>
  <button type="submit">Save</button>
</form>
${chosenName ? '' : `<p class="muted">Not set — you are shown as
<strong>${esc(user?.login || user?.email || 'a derived name')}</strong> until you choose one.</p>`}
</section>`);
