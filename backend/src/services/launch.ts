// Records the launch format in the project brief and creates the matching draft deliverable ticket.
import { z } from 'zod';
import {
  launchFormats, launchLimitation, normalizeArchitecture, type Launch, type LaunchFormat, type LaunchRuntime
} from '@darkfab/contract/launch';
import { row, run, parse } from '../db.ts';
import { excludeTicketFiles } from './repository-files.ts';

const target = z.string().max(40).nullish();
const launchSchema = z.object({
  format: z.enum(launchFormats.map(([format]) => format) as [LaunchFormat, ...LaunchFormat[]]),
  platform: target,
  architecture: target,
  notes: z.string().max(4000).optional()
});

const RUNTIME_NOTE = 'Detected runtime: ';
const LIMITATION_NOTE = 'Limitation: ';
const LIMITATION_MARKER = '[launch-limitation]';
const marker = (format: LaunchFormat) => `[launch-deliverable:${format}]`;

export function launchRuntime(): LaunchRuntime {
  return { platform: process.platform, architecture: normalizeArchitecture(process.arch) };
}

/** Validates and normalizes a launch object; null when it is invalid. */
export function normalizeLaunch(input: unknown, runtime = launchRuntime()): Launch | null {
  const parsed = launchSchema.safeParse(input);
  if (!parsed.success) return null;
  const { format, platform, architecture, notes = '' } = parsed.data;
  const undecided = format === 'undecided';
  const launch: Launch = {
    format,
    platform: undecided ? null : platform?.trim().toLowerCase() || null,
    architecture: undecided ? null : (architecture && normalizeArchitecture(architecture)) || null,
    notes: ''
  };
  // Generated lines are replaced on every save so that they never go stale or repeat.
  const custom = notes.split('\n')
    .filter(line => !line.startsWith(RUNTIME_NOTE) && !line.startsWith(LIMITATION_NOTE)).join('\n').trim();
  const limitation = launchLimitation(launch, runtime);
  launch.notes = [custom, `${RUNTIME_NOTE}${runtime.platform} ${runtime.architecture}`, limitation && LIMITATION_NOTE + limitation]
    .filter(Boolean).join('\n');
  return launch;
}

const targetOf = (launch: Launch, runtime: LaunchRuntime) =>
  `${launch.platform || runtime.platform} ${launch.architecture || runtime.architecture}`;

function deliverable(launch: Launch, definition: Record<string, any>, runtime: LaunchRuntime) {
  const format = launch.format as Exclude<LaunchFormat, 'undecided'>;
  const limitation = launchLimitation(launch, runtime);
  const requestedTarget = targetOf(launch, runtime);
  const known = (command: unknown, fallback: string) => typeof command === 'string' && command.trim() ? `\`${command.trim()}\`` : fallback;
  const install = known(definition.installCommand, 'choose and document the dependency install command');
  const build = known(definition.buildCommand, 'choose and document the build command');
  const custom = launch.notes.split('\n')
    .filter(line => !line.startsWith(RUNTIME_NOTE) && !line.startsWith(LIMITATION_NOTE)).join('\n');

  const kinds = {
    desktop: {
      title: 'Deliver desktop executable',
      goal: 'Package the application as a desktop executable that starts on the target system. A web server alone does not satisfy this.',
      delivery: 'Packaging and launch: package a native executable and document how to start it by double-click or from a terminal.',
      artifact: 'dist/desktop/ (document the exact file name)',
      smoke: 'Start the packaged executable on a clean target system, confirm the main window opens, then close it without errors.'
    },
    web: {
      title: 'Deliver web app',
      goal: 'Deliver the application as a web app that can be started and opened in a browser.',
      delivery: `Start command: ${known(definition.startCommand, 'choose and document it')}. Port: 3000 unless the project already uses another one. URL: http://127.0.0.1:<port>/.`,
      artifact: 'the production build output directory (document the exact path)',
      smoke: 'Run the start command, open the URL and confirm that the start page answers with HTTP 200.'
    },
    cli: {
      title: 'Deliver command-line tool (CLI)',
      goal: 'Deliver the application as a command-line tool.',
      delivery: 'Installation: document the install command. Example invocation: document at least one real command with its expected output, such as `<tool> --help`.',
      artifact: 'dist/cli/ or the package built for installation (document the exact path)',
      smoke: 'Install the tool in a clean environment, run the example invocation and confirm exit code 0 and the expected output.'
    },
    other: {
      title: 'Deliver custom launch format',
      goal: 'Deliver the application in the custom format described by the project owner.',
      delivery: `Custom delivery criteria: ${custom || 'none recorded yet. Agree them with the project owner before approval.'}`,
      artifact: 'agree and document the location',
      smoke: 'Follow the agreed start or delivery steps on the target system and confirm the expected result.'
    }
  };
  const kind = kinds[format];
  const description = [
    limitation ? `${LIMITATION_NOTE}${limitation}` : '',
    kind.goal,
    `Target: ${requestedTarget}.`,
    `Dependencies: ${install}; document any system packages and build tools needed for this target.`,
    `Build steps: ${build}, then produce the deliverable for the target.`,
    `Artifact location: ${kind.artifact}.`,
    kind.delivery,
    `Smoke test: ${kind.smoke}`,
    custom && format !== 'other' ? `Custom requirements: ${custom}` : ''
  ].filter(Boolean).join('\n\n');
  return {
    title: kind.title,
    description,
    desired_behavior: kind.goal,
    unacceptable_behavior: `Delivering a different launch format or target than requested (${format}, ${requestedTarget}), or claiming support for a binary format that was not built and tested.`,
    acceptance: [`Build for ${requestedTarget} succeeds and the artifact is at the documented location.`, kind.delivery, `Smoke test passes: ${kind.smoke}`].join('\n'),
    instructions: [marker(format), limitation ? `${LIMITATION_MARKER} Keep this ticket in Draft until the target is supported or changed.` : '']
      .filter(Boolean).join('\n')
  };
}

/** Brings target and limitation of an edited draft up to date while keeping every other edit. */
function retarget(ticket: Record<string, any>, launch: Launch, previous: Launch | undefined, runtime: LaunchRuntime) {
  const target = targetOf(launch, runtime);
  const limitation = launchLimitation(launch, runtime);
  const written = /^Target: (.+?)\.?$/m.exec(ticket.description)?.[1];
  const stale = written ?? targetOf(previous ?? launch, runtime);
  const replace = (text: string) => text.replaceAll(stale, () => target);
  let description = replace(ticket.description.split('\n')
    .filter((line: string) => !line.startsWith(LIMITATION_NOTE)).join('\n').trim());
  if (!written) description = `Target: ${target}.\n\n${description}`;
  const instructions = ticket.instructions.split('\n').filter((line: string) => !line.includes(LIMITATION_MARKER));
  if (limitation) instructions.push(`${LIMITATION_MARKER} Keep this ticket in Draft until the target is supported or changed.`);
  return {
    title: ticket.title,
    description: [limitation && LIMITATION_NOTE + limitation, description].filter(Boolean).join('\n\n'),
    desired_behavior: replace(ticket.desired_behavior),
    unacceptable_behavior: replace(ticket.unacceptable_behavior),
    acceptance: replace(ticket.acceptance),
    instructions: instructions.join('\n')
  };
}

/** Remembers the deliverable and its requested target independently of the editable ticket text. */
function record(ticketId: number, launch: Launch) {
  run('INSERT OR REPLACE INTO launch_deliverables(ticket_id,format,platform,architecture) VALUES (?,?,?,?)',
    ticketId, launch.format, launch.platform, launch.architecture);
}

/**
 * Keeps one deliverable ticket for the selected launch format: creates the draft when none exists (also after it was
 * deleted), regenerates an untouched draft and moves an edited draft to a changed target.
 */
export function syncDeliverableTicket(projectId: number, previous: Launch | undefined) {
  const project = row('SELECT * FROM projects WHERE id=?', projectId)!;
  const definition = parse<Record<string, any>>(project.definition, {});
  const launch: Launch | undefined = definition.launch;
  if (!launch || launch.format === 'undecided') return;
  const runtime = launchRuntime();
  const spec = deliverable(launch, definition, runtime);
  const recorded = row('SELECT t.* FROM tickets t JOIN launch_deliverables d ON d.ticket_id=t.id WHERE t.project_id=? AND d.format=? ORDER BY t.id LIMIT 1',
    projectId, launch.format);
  const existing = recorded ?? row('SELECT * FROM tickets WHERE project_id=? AND (instr(instructions,?)>0 OR title=?) ORDER BY id LIMIT 1',
    projectId, marker(launch.format), spec.title);
  if (!existing) {
    excludeTicketFiles(project.repo_path);
    const id = run('INSERT INTO tickets(title,description,desired_behavior,unacceptable_behavior,acceptance,instructions,project_id) VALUES (?,?,?,?,?,?,?)',
      ...Object.values(spec), projectId).lastInsertRowid;
    record(Number(id), launch);
    return;
  }
  const marked = Boolean(recorded) || existing.instructions.includes(marker(launch.format));
  // Tickets without the marker or a target line were written by hand and are never rewritten.
  if (existing.status !== 'draft' || !(marked || /^Target: /m.test(existing.description))) return;
  record(existing.id, launch);
  const targetChanged = previous?.format !== launch.format || targetOf(previous, runtime) !== targetOf(launch, runtime);
  const next = marked && existing.revision === 1 ? spec
    : targetChanged ? retarget(existing, launch, previous, runtime) : null;
  if (!next || Object.entries(next).every(([column, value]) => existing[column] === value)) return;
  run('UPDATE tickets SET title=?,description=?,desired_behavior=?,unacceptable_behavior=?,acceptance=?,instructions=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',
    ...Object.values(next), existing.id);
}

/** Why a draft deliverable ticket may not be approved yet; '' when nothing blocks it. */
export function launchBlock(ticket: Record<string, any>): string {
  if (ticket.status !== 'draft') return '';
  const recorded = row('SELECT format,platform,architecture FROM launch_deliverables WHERE ticket_id=?', ticket.id);
  if (recorded) return launchLimitation(recorded as Launch, launchRuntime());
  // Ticket files imported into another installation have no record, only their text.
  return String(ticket.instructions).includes(LIMITATION_MARKER)
    ? 'This ticket targets an unsupported platform. Change the project launch target, or edit the ticket to resolve the limitation, before approving it.'
    : '';
}
