#!/usr/bin/env node
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local', quiet: true });
dotenv.config({ quiet: true });
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { program } from 'commander';
import { initCommand } from './commands/init.js';
import { roleCommand, roleAssignCommand } from './commands/role.js';
import { contributeCommand } from './commands/contribute.js';
import { importCommand } from './commands/import.js';
import { authCommand } from './commands/auth.js';
import { askCommand } from './commands/ask.js';
import { briefCommand } from './commands/brief.js';
import { contextCommand } from './commands/context.js';
import { statusCommand } from './commands/status.js';
import { doctorCommand } from './commands/doctor.js';
import { statsCommand } from './commands/stats.js';
import { DEFAULT_WINDOW_DAYS } from '../src/metrics.js';
import { configManagerCommand, configModelCommand, configGithubRawBaseCommand, configManagerEmailCommand, configDeployUrlCommand, configProviderCommand, configNameCommand, configReviewPolicyCommand } from './commands/config.js';
import { reviewListCommand, reviewApproveCommand, reviewRejectCommand } from './commands/review.js';
import { recordHistoryCommand } from './commands/records.js';
import {
  managerListCommand, managerAddCommand, managerRemoveCommand, managerTransferCommand,
} from './commands/manager.js';
import {
  snapshotCreateCommand, snapshotListCommand, snapshotShowCommand,
  snapshotApproveCommand, snapshotRejectCommand, snapshotCurrentCommand,
} from './commands/snapshot.js';
import { setupCommand } from './commands/setup.js';
import { memberAddCommand, memberListCommand, memberRmCommand, memberScopeCommand, memberExternalCommand } from './commands/member.js';
import { mcpCommand } from './commands/mcp.js';
import { connectCommand } from './commands/connect.js';
import { workstreamProposeCommand, workstreamListCommand, workstreamUseCommand, workstreamAddCommand } from './commands/workstream.js';
import {
  taskAddCommand, taskListCommand, taskShowCommand,
  taskDoneCommand, taskReopenCommand, taskAssignCommand, taskRmCommand, taskArchiveCommand,
  taskCompileCommand, taskAttachCommand,
} from './commands/task.js';
import { getTeamctxDir } from '../src/storage.js';
import { runWithActor } from '../src/actor.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf-8'));

program.name('teamctx').description('AI-native version control for team context').version(pkg.version);

program.command('setup').description('Create a private GitHub repo and initialize teamctx').action(setupCommand);
program.command('init').description('Set up teamctx in an existing git repo').action(initCommand);

const role = program.command('role').description('Manage team roles');
role.command('add').description('Add a new role (AI-assisted)')
  .option('--suggest', 'AI suggests roles from context')
  .option('--workstream <id>', 'Bind this role to a workstream (default: active)')
  .action(opts => roleCommand('add', opts));
role.command('list').description('List all roles').action(() => roleCommand('list', {}));
role.command('assign <slug>').description("Move a role to a workstream and regenerate its context")
  .requiredOption('--workstream <id>', 'Target workstream id')
  .action(roleAssignCommand);

program.command('brief').description('What you are working on and the context behind it — read this before you start')
  .action(briefCommand);
program.command('contribute <text>').description('Add context — AI proposes changes and enqueues for manager approval')
  .option('--decision', 'Tag as a human decision')
  .option('--auto-approve', 'Skip the y/n confirmation on the proposed diff')
  .option('--apply', 'Apply immediately instead of enqueueing for approval (solo mode)')
  .option('--workstream <id>', 'Target workstream (default: active)')
  .action(contributeCommand);

program.command('ask <question>').description("Ask a question, answered from your team's context")
  .option('--role <slug>', "Answer from a specific role's perspective")
  .option('--workstream <id>', 'Answer from a specific workstream (default: role\'s workstream, else active)')
  .option('--audit', 'Append a per-contribution source list to the answer')
  .action(askCommand);

program.command('import [selector...]').description('Import documents as contributions for manager review')
  .option('--from <connector>', 'Where to import from (default: folder — local .md/.txt paths)')
  .option('--workstream <id>', 'Target workstream (default: active)')
  .option('--since <date>', 'Only import material newer than this (connectors that have a timeline)')
  .option('--dry-run', 'List what would be imported without distilling or queueing')
  .action(importCommand);
program.command('auth <connector>').description('Log in to an import connector and save credentials to .env.local')
  .option('--env-file <path>', 'Write to a different file (default: .env.local)')
  .action(authCommand);
program.command('context <role>').description('Print role context MD to stdout').action(contextCommand);
program.command('status').description('Show project summary').action(statusCommand);
program.command('doctor').description('Check the setup and say how to fix each problem')
  .option('--offline', 'Skip the checks that need the network')
  .action(doctorCommand);
program.command('stats').description('Team metrics from your own history — no AI call, nothing leaves the machine')
  .option('--since <date>', `Start of the window (default: last ${DEFAULT_WINDOW_DAYS} days)`)
  .option('--workstream <id>', 'Narrow every metric to one workstream')
  .option('--waits', 'List every review wait, slowest first')
  .option('--json', 'Print the raw numbers instead of a table')
  .action(statsCommand);
program.command('connect')
  .description('Print the URL a team member pastes into their AI client')
  .action(connectCommand);

program.command('mcp').description('Start MCP server over stdio (for Claude Code, Claude Desktop, Cursor, etc.)')
  .option('-p, --project <path>', 'Absolute path to the teamctx project (defaults to $TEAMCTX_PROJECT_DIR or cwd)')
  .action(mcpCommand);

const manager = program.command('manager').description('Who manages this project: a primary manager and co-managers');
manager.command('list').description('Show the primary manager and co-managers').action(managerListCommand);
manager.command('add <email>').description('Make someone a co-manager (manager only)')
  .option('--yes', 'Skip the confirmation')
  .action(managerAddCommand);
manager.command('remove <email>').description('Remove a co-manager; removing yourself is stepping down (manager only)')
  .option('--yes', 'Skip the confirmation')
  .action(managerRemoveCommand);
manager.command('transfer <email>').description('Hand the primary manager role to someone else (primary only)')
  .option('--step-down', 'Also stop being a manager yourself')
  .option('--yes', 'Skip the confirmation')
  .action(managerTransferCommand);

const member = program.command('member').description('Who is on this project');
member.command('add <username-or-email>').description('Add someone to the project (manager only)')
  .option('--name <name>', 'Display name, if different from the handle')
  .option('--invite', 'Also invite them to the GitHub repository')
  .option('--permission <level>', 'Repository permission when inviting (pull|triage|push|maintain|admin)', 'push')
  .option('--workstream <id...>', 'Limit them to these workstreams (default: the whole project)')
  .action(memberAddCommand);
member.command('scope <username-or-email>').description('Change which workstreams a member may reach (manager only)')
  .option('--workstream <id...>', 'Workstreams they may reach; omit to give them the whole project')
  .action(memberScopeCommand);
member.command('external <username-or-email>').description('List a member as external (an advisor or contractor); --regular undoes it (manager only)')
  .option('--regular', 'Put them back as a regular team member')
  .action(memberExternalCommand);
member.command('list').description('List project members').action(memberListCommand);
member.command('rm <username-or-email>').description('Remove someone from the project roster (does not revoke GitHub access)')
  .action(memberRmCommand);

const record = program.command('record').description('Read the governed records — decisions, rules, assumptions');
record.command('history <id>').description("Show a record's trail: its versions, who changed it, and what it replaced")
  .action(recordHistoryCommand);

const review = program.command('review').description('Review pending contributions awaiting manager approval');
review.command('list').description('List all pending contributions').action(reviewListCommand);
review.command('approve <id>').description('Approve a pending contribution — applies it to shared context')
  .option('--replaces <record>', 'Replace a flagged decision or rule (id or key; repeat for multiple conflicts)', (value, previous) => [...previous, value], [])
  .action(reviewApproveCommand);
review.command('reject <id>').description('Reject a pending contribution — archives with optional reason')
  .option('--reason <text>', 'Reason for rejection (archived alongside the item)')
  .action(reviewRejectCommand);

const snapshot = program.command('snapshot').description('Version and approve the whole shared context as a known-good state');
snapshot.command('create').description('Freeze the current shared context as a pending snapshot')
  .option('-m, --message <text>', 'Label for the snapshot (e.g. "pre-launch freeze")')
  .action(snapshotCreateCommand);
snapshot.command('list').description('List all snapshots (marks the current-approved with *)').action(snapshotListCommand);
snapshot.command('show <id>').description('Print the snapshotted shared context to stdout (id or unique prefix)').action(snapshotShowCommand);
snapshot.command('approve <id>').description('Approve a pending snapshot — updates the current-approved pointer').action(snapshotApproveCommand);
snapshot.command('reject <id>').description('Reject a pending snapshot')
  .option('--reason <text>', 'Reason for rejection (recorded in the snapshot)')
  .action(snapshotRejectCommand);
snapshot.command('current').description('Show the current-approved snapshot').action(snapshotCurrentCommand);

const workstream = program.command('workstream').description('Manage the parts of the work (workstreams)');
workstream.command('propose').description('AI proposes how this project is organised — which parts become workstreams, and how people fit in each')
  .action(workstreamProposeCommand);
workstream.command('add <name>').description('Add a part of the work, optionally under another one (manager only)')
  .option('--under <id>', 'Put it under this workstream')
  .action(workstreamAddCommand);
workstream.command('list').description('List all workstreams and their assigned roles').action(workstreamListCommand);
workstream.command('use [id]').description('Set the active workstream for contribute/ask — omit the id to work on the project itself')
  .action(workstreamUseCommand);

const task = program.command('task').description('Track tasks and compile AI-ready per-task prompts on demand');
task.command('add <title>').description('Add a new task (default owner: you, default workstream: active)')
  .option('--owner <name>', 'Assign to someone other than yourself')
  .option('--workstream <id>', 'Target workstream (default: active)')
  .action(taskAddCommand);
task.command('list').description('List tasks (defaults to open tasks in active workstream)')
  .option('--status <state>', 'Filter by status (open|done)')
  .option('--mine', 'Only your own tasks')
  .option('--owner <name>', 'Filter by owner')
  .option('--workstream <id>', 'Filter by workstream')
  .option('--all', 'Include all statuses and all workstreams')
  .action(taskListCommand);
task.command('show <id>').description('Show a task by id or unique prefix').action(taskShowCommand);
task.command('done <id>').description('Mark a task done').action(taskDoneCommand);
task.command('reopen <id>').description('Reopen a done task').action(taskReopenCommand);
task.command('assign <id>').description('Reassign a task')
  .requiredOption('--owner <name>', 'New owner')
  .action(taskAssignCommand);
task.command('rm <id>').description('Remove a task (and its compiled prompt file, if any)')
  .option('--reason <text>', 'Why an accepted task is leaving the plan (manager only; required for an accepted task)')
  .action(taskRmCommand);
task.command('archive <id>').description('Retire a task that has work on it — keeps its number and outputs, leaves it out of the context')
  .option('--unarchive', 'Bring an archived task back to open instead')
  .action(taskArchiveCommand);
task.command('compile <id>').description('Generate an AI-ready prompt file for the task (AI call — writes context/tasks/<id>.md)')
  .option('--role <slug>', 'Frame the prompt for a specific role')
  .option('--force', 'Regenerate even if the workstream has not changed since last compile')
  .action(taskCompileCommand);
task.command('attach <id> <paths...>').description('Attach a file, folder or glob as working output(s) on the task (up to 10 MB each; stored in the repo)')
  .option('--title <text>', 'A title for the output (one file only; default: the file name)')
  .option('--note <text>', 'A note for the manager about what the file is (one file only)')
  .option('--recursive', 'When a folder is given, descend into sub-folders too')
  .option('--allow-secrets', 'Attach even if a file looks like it contains a secret (scanned by default)')
  .action(taskAttachCommand);

const config = program.command('config').description('View or change project settings');
config.command('name [value]').description('Get or set your own display name on contributions (personal; not committed)')
  .option('--clear', 'Drop the override and derive the name from your identity again')
  .action(configNameCommand);
config.command('provider [value]').description('Get or set the AI provider (anthropic|openai|gemini)').action(configProviderCommand);
config.command('model [value]').description('Get or set the AI model').action(configModelCommand);
config.command('github-raw-base [value]').description('Get or set the GitHub raw base URL').action(configGithubRawBaseCommand);
config.command('manager').description('Show who may approve or reject; change it with `teamctx manager`')
  .option('--repair', 'Re-pin a display-name gate that nobody can match to your own identity')
  .action(configManagerCommand);
config.command('review-policy [value]').description('Show or set how much of a contribution needs manager approval (manager only)')
  .action(configReviewPolicyCommand);
config.command('manager-email [value]').description('Get or set the manager email for contribution notifications').action(configManagerEmailCommand);
config.command('deploy-url [value]').description('Get or set the Vercel deploy URL').action(configDeployUrlCommand);

function formatError(err) {
  const raw = err?.message || String(err);
  const jsonStart = raw.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart));
      const msg = parsed?.error?.message || parsed?.message;
      if (msg) return msg;
    } catch { /* fall through */ }
  }
  return raw.split('\n')[0];
}

// One actor context for the whole command. resolveActor memoizes inside this
// scope, so identity is worked out once instead of once per call site — some
// commands ask three times, and each miss costs two git subprocesses.
runWithActor(null, () => program.parseAsync()).catch(err => {
  console.error(`\nError: ${formatError(err)}\n`);
  process.exit(1);
});
