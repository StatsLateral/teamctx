import { projectPicker, providerLabel, providerSelect } from './form-bits.js';
import { esc, navBar, shell } from './theme.js';

/** How a connected cloud account is named to the person. */
const CONN_LABEL = { gdrive: 'Google Drive', dropbox: 'Dropbox', m365: 'Microsoft SharePoint' };

/**
 * The settings page: keys, the projects they are shared with, lent access and
 * agents. Moved here whole from the routes file — see src/views/theme.js.
 */
export const settingsPage = ({
  user, hasKey, chosenName = '', saved, error, confirmRemove = null, shared = [], lent = [], brokenLent = [], repos = [], agents = [], newAgent = null, rotated = [], stillShared = [], slack = [], secretsMissing = false, appConfigured = false, installed = [], connectors = [], connected = null, disconnected = null }) => shell('Settings', `
${navBar({ user, current: '/settings' })}
<h1>Settings</h1>
${secretsMissing ? '<div class="bad">An administrator must set <code>TEAMCTX_SECRET_KEYS</code> on this deployment before a key or credential can be saved — until then those writes are refused rather than stored in the clear.</div>' : ''}
${saved ? '<div class="ok">Saved.</div>' : ''}
${connected ? `<div class="ok">${esc(CONN_LABEL[connected] || connected)} is connected.</div>` : ''}
${disconnected ? `<div class="ok">${esc(CONN_LABEL[disconnected] || disconnected)} is disconnected.</div>` : ''}
${rotated.length ? `<div class="ok">The projects you had shared your old key with are now on the new one:
${rotated.map(esc).join(', ')}. Nothing else about them changed.</div>` : ''}
${stillShared.length ? `<div class="bad">Your key is cleared here, but these projects are still
running on the copy you shared with them: ${stillShared.map(esc).join(', ')}. Removing it from a
project is separate, because everyone there without a key of their own loses the model when it
goes — take it out below when you are ready.</div>` : ''}
${error ? `<div class="bad">${esc(error)}</div>` : ''}
${brokenLent.length ? `<div class="bad">GitHub has stopped honouring the access you lent to ${brokenLent.map(esc).join(', ')}, so members who sign in without a GitHub account are being turned away. Lend access again below to restore it.</div>` : ''}
${confirmRemove ? `<div class="bad">
<p><strong>${esc(confirmRemove)} runs on this key.</strong> You are its primary manager, so
anyone on it without a key of their own will lose the model as soon as it is removed.
To stop paying without that, hand the primary role to someone else first.</p>
<form method="POST" action="/settings/unshare" style="margin:.35rem 0">
  <input type="hidden" name="project" value="${esc(confirmRemove)}">
  <input type="hidden" name="confirm" value="1">
  <button type="submit">Remove it anyway</button>
  <a href="/settings">Keep it</a>
</form>
</div>` : ''}
${newAgent ? `<div class="ok">
<p><strong>${esc(newAgent.name)} can now reach ${esc(newAgent.project)}.</strong> Copy its
token now — it is not shown again, and it is not stored anywhere it can be read back.</p>
<label for="newAgentToken">Token</label>
<input id="newAgentToken" type="text" readonly value="${esc(newAgent.token)}" onfocus="this.select()">
<label for="newAgentUrl">Connector URL</label>
<input id="newAgentUrl" type="text" readonly value="${esc(newAgent.url)}" onfocus="this.select()">
<p class="muted">Send requests to the URL with <code>Authorization: Bearer &lt;token&gt;</code>.</p>
</div>` : ''}

<div class="cols">
<section class="card">
<h2>Your name</h2>
<p class="muted">What you are called on your tasks, contributions and the project
history. Kept against you, not any one project, so it follows you everywhere. A
project manager can still set a different name for you on their roster.</p>
<form method="POST" action="/settings/name">
  <label for="displayName">Your name</label>
  <input id="displayName" name="name" type="text" maxlength="80" autocomplete="name"
    value="${esc(chosenName)}" placeholder="e.g. Priya Nair">
  <button type="submit">Save</button>
</form>
</section>

<section class="card">
<h2>Your AI key</h2>
<p class="muted">Used only by the tools that call a model. Stored against your
email address, so it is yours whether you sign in with GitHub or Google. Never
written to your repo.</p>
<form method="POST" action="/settings">
  <label for="provider">Provider</label>
  <select id="provider" name="provider">
    <option value="anthropic">Anthropic</option>
    <option value="openai">OpenAI</option>
    <option value="gemini">Google Gemini</option>
  </select>
  <label for="apiKey">API key${hasKey ? ' (a key is already saved — entering one replaces it)' : ''}</label>
  <input id="apiKey" name="apiKey" type="password" autocomplete="off" placeholder="sk-ant-…" required>
  <button type="submit">Save</button>
</form>

</section>

<section class="card">
<h2>Connected accounts</h2>
<p class="muted">Connect a cloud drive once, then share it with the projects you
choose. teamctx uses it only to check whether a file you linked has changed —
never its contents. On a project where you are the primary manager, a connection
you share is the fallback for members who have not connected one of their own —
so any member working a task there can check a link through your connection and
learn whether it opens that file and when it last changed (never its contents),
even a file they could not open themselves.
Disconnecting removes teamctx's copy of the grant; it stays active in your Google
account until you remove it there, under Google &rarr; Security &rarr; Third-party access.</p>
${connectors.map(c => `
<div style="margin:.35rem 0 1rem">
<form method="POST" action="/settings/disconnect" style="margin:.35rem 0">
  <input type="hidden" name="provider" value="${esc(c.provider)}">
  <span>${esc(CONN_LABEL[c.provider] || c.provider)}${c.account ? ` — connected as ${esc(c.account)}` : ' — connected'}</span>
  <button type="submit" class="link">Disconnect</button>
</form>
${(c.shares || []).length ? `<p class="muted">Shared with:</p>${c.shares.map(slug => `
<form method="POST" action="/settings/connect/unshare" style="margin:.35rem 0">
  <input type="hidden" name="provider" value="${esc(c.provider)}">
  <input type="hidden" name="project" value="${esc(slug)}">
  <code>${esc(slug)}</code>
  <button type="submit" class="link">Stop sharing</button>
</form>`).join('')}` : ''}
<form method="POST" action="/settings/connect/share" style="margin:.35rem 0">
  <input type="hidden" name="provider" value="${esc(c.provider)}">
  <label for="connShare-${esc(c.provider)}">Share ${esc(CONN_LABEL[c.provider] || c.provider)} with a project</label>
  ${projectPicker(`connShare-${esc(c.provider)}`, repos)}
  <button type="submit">Share</button>
</form>
</div>`).join('')}
${connectors.some(c => c.provider === 'gdrive') ? '' : `
<form method="GET" action="/settings/connect/gdrive" style="margin:.35rem 0">
  <button type="submit">Connect Google Drive</button>
</form>`}
</section>

<section class="card">
<h2>Add a key to a project</h2>
<p class="muted">Open to anyone on the project. The project runs on its primary
manager's key for anyone who has no key of their own, never overriding someone's
own. Yours is used while you are its primary manager, and you pay for what the
project spends while it is.</p>
${shared.length ? `<p class="muted">You have added a key to:</p>${shared.map(slug => `
<form method="POST" action="/settings/unshare" style="margin:.35rem 0">
  <input type="hidden" name="project" value="${esc(slug)}">
  <code>${esc(slug)}</code>
  <button type="submit" class="link">Remove my key</button>
</form>`).join('')}` : ''}
<form method="POST" action="/settings/share">
  <label for="project">Project</label>
  ${projectPicker('project', repos)}
${hasKey ? `
  <label style="font-weight:400;margin-top:1rem">
    <input type="checkbox" name="useMyKey" value="1" checked
           onchange="document.getElementById('shareKeyFields').hidden = this.checked"
           style="width:auto;margin-right:.4rem">
    Share the key I already saved above
  </label>
  <p class="muted">A provider shows a key once. If you no longer have it to hand,
  this is the way to share it.</p>` : ''}
  <div id="shareKeyFields"${hasKey ? ' hidden' : ''}>
    <label for="shareProvider">Provider</label>
    <select id="shareProvider" name="provider">
      <option value="anthropic">Anthropic</option>
      <option value="openai">OpenAI</option>
      <option value="gemini">Google Gemini</option>
    </select>
    <label for="shareKey">API key to share</label>
    <input id="shareKey" name="apiKey" type="password" autocomplete="off" placeholder="sk-ant-…">
  </div>
  <button type="submit">Add to project</button>
</form>

</section>

<section class="card">
<h2>Let members join without GitHub</h2>
<p class="muted">Roster members sign in with Google instead of GitHub; their work
still comes to you for review. This repository only.</p>
${appConfigured ? `<p class="muted"><strong>Legacy.</strong> Lends a token to every repository
you can reach. Prefer the GitHub App below — scoped to this one repository.</p>` : ''}
${lent.length ? `<p class="muted">Lending access to:</p>${lent.map(slug => `
<form method="POST" action="/settings/unlend" style="margin:.35rem 0">
  <input type="hidden" name="project" value="${esc(slug)}">
  <code>${esc(slug)}</code>${brokenLent.includes(slug) ? ' <span class="muted">— access has lapsed; lend it again to restore it</span>' : ''}
  <button type="submit" class="link">Stop lending</button>
</form>`).join('')}` : ''}
${user.id ? `<form method="POST" action="/settings/lend">
  <label for="lendProject">Project</label>
  ${projectPicker('lendProject', repos)}
  <button type="submit">Lend GitHub access</button>
</form>` : `<p class="muted">Lending needs a GitHub sign-in; a Google sign-in has no
GitHub credential to lend.</p>`}
${appConfigured ? `
<h3>Narrower: install the GitHub App</h3>
<p class="muted">Installs on just this repository. teamctx reaches it with a short-lived,
repo-scoped token and loses access the moment you uninstall. Preferred over lending.</p>
${installed.length ? `<p class="muted">Using the App on:</p>${installed.map(slug => `
<form method="POST" action="/settings/github-app/forget" style="margin:.35rem 0">
  <input type="hidden" name="project" value="${esc(slug)}">
  <code>${esc(slug)}</code>
  <button type="submit" class="link">Stop using the App</button>
  <span class="muted">— then uninstall it on GitHub to cut access</span>
</form>`).join('')}` : ''}
<form method="GET" action="/settings/github-app/install" style="margin-top:.4rem">
  <label for="appProject">Project</label>
  ${projectPicker('appProject', repos)}
  <button type="submit">Install the GitHub App</button>
</form>` : ''}
</section>

<section class="card">
<h2>Agents</h2>
<p class="muted">A token for a job that runs with nobody present. An agent can read
what it is assigned, send work for review, and close its own tasks — nothing else.
Its work always waits for a manager's approval, it sends at most 20 contributions a
day, and it reads through the GitHub access the project lends. It runs on its own AI
key if you give it one, and on the project key otherwise. Managers only.</p>
${agents.map(group => `<p class="muted"><code>${esc(group.project)}</code></p>${group.agents.map(a => `
<div style="margin:.5rem 0 .9rem">
  ${esc(a.name)} <span class="muted">— issued by ${esc(a.issuedBy)} on ${esc(String(a.createdAt).slice(0, 10))},
  ${a.lastUsedAt ? `last used ${esc(String(a.lastUsedAt).slice(0, 10))}` : 'never used'}</span>
  <div class="muted">Runs on ${a.key
    ? `its own ${esc(providerLabel(a.key.provider))} key, set by ${esc(a.key.setBy || 'a manager')} on ${esc(String(a.key.setAt).slice(0, 10))}`
    : 'the project key'}.</div>
  ${a.key?.failedAt ? `<div class="bad">${esc(providerLabel(a.key.provider))} rejected its own key on
  ${esc(String(a.key.failedAt).slice(0, 10))}, so it ran on the project key. Replace the key, or put it on the project key.</div>` : ''}
  <details>
    <summary class="muted">${a.key ? 'Change its key' : 'Give it its own key'}</summary>
    <form method="POST" action="/settings/agents/key">
      <input type="hidden" name="project" value="${esc(group.project)}">
      <input type="hidden" name="id" value="${esc(a.id)}">
      ${providerSelect(`agentKeyProvider-${esc(a.id)}`, 'provider')}
      <label for="agentKey-${esc(a.id)}">API key</label>
      <input id="agentKey-${esc(a.id)}" name="apiKey" type="password" autocomplete="off" required>
      <button type="submit">Save key</button>
    </form>
    ${a.key ? `<form method="POST" action="/settings/agents/key">
      <input type="hidden" name="project" value="${esc(group.project)}">
      <input type="hidden" name="id" value="${esc(a.id)}">
      <input type="hidden" name="clear" value="1">
      <button type="submit" class="link">Put it on the project key</button>
    </form>` : ''}
  </details>
  <form method="POST" action="/settings/agents/revoke" style="margin:.2rem 0">
    <input type="hidden" name="project" value="${esc(group.project)}">
    <input type="hidden" name="id" value="${esc(a.id)}">
    <button type="submit" class="link">Revoke</button>
  </form>
</div>`).join('')}`).join('')}
<form method="POST" action="/settings/agents">
  <label for="agentProject">Project</label>
  ${projectPicker('agentProject', repos)}
  <label for="agentName">Name</label>
  <input id="agentName" name="agentName" placeholder="Nightly report" maxlength="60" required>
  <label for="agentWorkstreams">Workstreams (optional)</label>
  <input id="agentWorkstreams" name="agentWorkstreams" placeholder="pricing, onboarding — leave empty for the whole project">
  <p class="muted">Give it work by assigning tasks to this name.</p>
  ${providerSelect('agentProvider', 'agentProvider')}
  <label for="agentApiKey">Its own AI key (optional)</label>
  <input id="agentApiKey" name="agentApiKey" type="password" autocomplete="off" placeholder="Leave empty to run on the project key">
  <p class="muted">If the provider ever rejects it, the agent runs on the project key and this page says so.</p>
  <button type="submit">Create agent</button>
</form>
</section>

<section class="card">
<h2>Slack</h2>
<p class="muted">Posts to a Slack channel when something is waiting for your
approval: its number, who sent it, a one-line summary and a link to it. The text
of what was sent never leaves teamctx. Approving stays in your assistant. The
webhook is kept here, never in your repository, and is not shown again. Managers
only.</p>
${slack.map(s => `
<form method="POST" action="/settings/slack" style="margin:.35rem 0">
  <input type="hidden" name="project" value="${esc(s.project)}">
  <input type="hidden" name="clear" value="1">
  <code>${esc(s.project)}</code>
  <span class="muted">— set by ${esc(s.setBy || 'a manager')}${s.setAt ? ` on ${esc(String(s.setAt).slice(0, 10))}` : ''}</span>
  <button type="submit" class="link">Stop</button>
</form>`).join('')}
<form method="POST" action="/settings/slack">
  <label for="slackProject">Project</label>
  ${projectPicker('slackProject', repos)}
  <label for="slackWebhook">Slack incoming webhook</label>
  <input id="slackWebhook" name="webhook" type="password" autocomplete="off" placeholder="https://hooks.slack.com/services/…" required>
  <p class="muted">Create one in Slack under Apps → Incoming Webhooks. Setting it again replaces it.</p>
  <button type="submit">Save</button>
</form>
</section>
</div>`, { wide: true });
