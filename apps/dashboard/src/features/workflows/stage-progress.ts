import { label, quantity, statusTone } from './model';
import type { Activity, Run } from './types';

export function budgetDuration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [
    hours && hours + 'h',
    minutes && minutes + 'm',
    seconds % 60 && (seconds % 60) + 's',
  ]
    .filter(Boolean)
    .join(' ');
}

export function elapsed(start: string, now: number) {
  const seconds = Math.floor((now - Date.parse(start)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? minutes + 'm ' + (seconds % 60) + 's'
    : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
}

export function activityText(activity: Activity, now: number) {
  const age = elapsed(activity.lastAt, now);
  const last = {
    check: 'Check output',
    turn: 'Agent turn',
    edit: 'File edit',
    command: 'Command',
    tool: 'Tool call',
  }[activity.kind];
  const details = [
    activity.commands && quantity(activity.commands, 'command'),
    activity.edits && quantity(activity.edits, 'edit'),
    activity.tools && quantity(activity.tools, 'tool call'),
  ].filter(Boolean);
  if (age) {
    const subject = details.length ? 'Last ' + last.toLowerCase() : last;
    details.push(subject + (age === '0s' ? ' just now' : ' ' + age + ' ago'));
  }
  return details.join(' · ');
}

export function stageProgress(run: Run) {
  const current = run.iterations.at(-1);
  const node = run.definition.nodes[run.index];
  const attempts = current?.attempts ?? [];
  const last = attempts.at(-1);
  const running = run.status === 'running' && !run.stop;
  const active =
    run.status === 'running' &&
    last &&
    last.nodeId === node?.id &&
    ['reserved', 'running'].includes(last.status)
      ? last
      : undefined;
  const activity =
    active && run.activity?.attemptId === active.id ? run.activity : undefined;
  const kind = active?.kind ?? run.nextKind;
  const retry = running && kind === 'retry';
  const rework = running && kind === 'rework';
  const title = retry ? 'Retrying' : rework ? 'Reworking' : label(run.status);
  const tone = retry || rework ? 'waiting' : statusTone(run.status);
  const limit = retry
    ? node?.retries
    : (run.budget?.repairs ?? run.definition.limits.rework);
  const count = retry
    ? run.retries
    : run.budget
      ? run.repairsUsed
      : current?.reworks;
  const round = count && limit ? ' ' + count + ' of ' + limit : '';
  // Retain the original finding while the repair is being checked. A later
  // pass by the same reviewer closes it, even when another stage follows.
  const stalled = run.status === 'input' && last?.repair === 'stalled';
  const stopped =
    stalled || (run.canRepair && run.status === 'failed') ? run.reason : '';
  let issue;
  if (stopped || (running && (retry || rework || current?.reworks))) {
    const passed = new Set<string>();
    for (let i = attempts.length - 1; i >= 0; i--) {
      const attempt = attempts[i];
      if (attempt.status === 'passed') passed.add(attempt.nodeId);
      if (attempt.status === 'failed' && !passed.has(attempt.nodeId)) {
        issue = attempt;
        break;
      }
    }
  }
  const source =
    issue && run.definition.nodes.find((n) => n.id === issue.nodeId);
  const changing =
    rework && (issue?.repair === 'change' || issue?.repair === 'stalled');
  const action = retry
    ? 'Retry' + round
    : changing
      ? 'Changing approach'
      : rework
        ? 'Rework' + round
        : '';
  return {
    active,
    activity,
    title: stalled ? 'Needs input' : title,
    stalled,
    tone,
    stopped,
    action,
    issue,
    source,
    retry,
    rework,
  };
}
