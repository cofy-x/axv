import { useRef, useState, type ReactNode } from 'react';
import { Checkbox, Select, type DesktopAPI } from '@cofy-x/axv-nextstep';
import { APIError } from '../../shared/api/http';
import type { Project } from '../../shared/domains/projects/api';
import { workflowsAPI } from './api';
import type { useOperation } from './common';
import { quantity } from './model';
import { hostAccess } from './ReviewCheck';
import { budgetDuration } from './stage-progress';
import type {
  Definition,
  Run,
  RunBudget,
  Workflow,
  WorkflowNode,
} from './types';

function Disclosure({
  title,
  children,
}: {
  title: ReactNode;
  children: ReactNode;
}) {
  return (
    <details className="wf-section">
      {/* The dialog cycles through explicit tab stops and treats Enter as its default action. */}
      <summary
        className="ns-disclosure"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.stopPropagation();
        }}
      >
        {title}
      </summary>
      <div className="wf-stack">{children}</div>
    </details>
  );
}

function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [
    hours && quantity(hours, 'hour'),
    minutes && quantity(minutes, 'minute'),
    seconds % 60 && quantity(seconds % 60, 'second'),
  ]
    .filter(Boolean)
    .join(' ');
}

function stageNames(stages: WorkflowNode[]) {
  return stages.map((stage) => stage.name).join(', ');
}

function initialBudget({ limits }: Definition, repair?: Run): RunBudget {
  return {
    iterations: repair?.budget?.iterations ?? limits.iterations,
    seconds: limits.seconds,
    repairs: Math.max(repair ? 1 : 0, limits.rework),
  };
}

function BudgetFields({
  initial,
  repair,
  change,
}: {
  initial: RunBudget;
  repair?: Run;
  change?: (budget: RunBudget) => void;
}) {
  const [budget, setBudget] = useState(initial);
  const first = repair?.iteration ?? 1;
  const last = repair ? initial.iterations : 100;
  const minimum = repair ? 1 : 0;
  const times = new Set([
    initial.seconds,
    ...[
      15, 30, 60, 90, 120, 180, 240, 360, 480, 720, 1440, 2880, 4320, 10080,
    ].map((m) => m * 60),
  ]);

  function update(values: Partial<RunBudget>) {
    const next = { ...budget, ...values };
    setBudget(next);
    change?.(next);
  }

  return (
    <div className="wf-budget" role="group" aria-label="Run budget">
      <div
        className="wf-budget-fields"
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.stopPropagation();
        }}
      >
        <Select
          label="Max iterations"
          value={budget.iterations}
          onChange={(e) =>
            update({ iterations: Number(e.currentTarget.value) })
          }
        >
          {Array.from({ length: last - first + 1 }, (_, i) => (
            <option key={i} value={first + i}>
              {i + 1}
            </option>
          ))}
        </Select>
        <Select
          label="Total time"
          value={budget.seconds}
          onChange={(e) => update({ seconds: Number(e.currentTarget.value) })}
        >
          {[...times]
            .sort((a, b) => a - b)
            .map((s) => (
              <option key={s} value={s}>
                {budgetDuration(s)}
              </option>
            ))}
        </Select>
        <Select
          label="Shared repairs"
          value={budget.repairs}
          onChange={(e) => update({ repairs: Number(e.currentTarget.value) })}
        >
          {Array.from({ length: 101 - minimum }, (_, i) => (
            <option key={i} value={i + minimum}>
              {i + minimum || 'None'}
            </option>
          ))}
        </Select>
      </div>
      {!budget.repairs && <p>Stop on the first failed check.</p>}
    </div>
  );
}

function RepairScope({ run }: { run: Run }) {
  const iteration = run.iterations.at(-1);
  const failed = iteration?.attempts.at(-1);
  const findings = failed?.result.findings ?? [];
  const summary = failed?.result.summary || failed?.error || run.reason;
  return (
    <>
      <div>
        <strong>
          Continue iteration {run.iteration} · {iteration?.objective}
        </strong>
        <p>Repair and recheck this topic. Files must match the failed run.</p>
      </div>
      <Disclosure
        title={
          <>
            <span>
              Failed check
              {findings.length > 0 &&
                ' · ' + quantity(findings.length, 'finding')}
            </span>
            <span className="wf-authorization-preview" aria-hidden="true">
              {summary}
            </span>
          </>
        }
      >
        <p>
          <strong>{run.node}</strong> · {summary}
        </p>
        {findings.map((finding, index) => (
          <p key={index}>
            <strong>{finding.output}</strong> · {finding.action}
          </p>
        ))}
        <code>Source run · {run.id}</code>
      </Disclosure>
    </>
  );
}

function HostChecks({
  checks,
  cycle,
  change,
}: {
  checks: WorkflowNode[];
  cycle?: boolean;
  change?: (enabled: boolean) => void;
}) {
  const [automatic, setAutomatic] = useState(false);
  const canApprove = cycle && checks.some((node) => node.approval);
  const commands = new Map<string, WorkflowNode[]>();
  for (const node of checks) {
    const args = JSON.stringify(node.command);
    commands.set(args, [...(commands.get(args) ?? []), node]);
  }

  return (
    <div className="wf-caution wf-stack">
      {Array.from(commands, ([args, stages]) => {
        const ungated = stages.filter((stage) => !stage.approval);
        return (
          <div key={args}>
            <strong>Host check</strong> ·{' '}
            {cycle ? 'After implementation and refinement' : stageNames(stages)}
            <pre>{args}</pre>
            {!automatic && ungated.length > 0 && (
              <p>Runs without approval · {stageNames(ungated)}</p>
            )}
          </div>
        );
      })}
      <p>{hostAccess}</p>
      {canApprove && (
        <>
          <Checkbox
            checked={automatic}
            onChange={(event) => {
              setAutomatic(event.currentTarget.checked);
              change?.(event.currentTarget.checked);
            }}
          >
            Auto-approve checks for this run
          </Checkbox>
          {automatic && (
            <p role="status">
              Includes retries and repairs, even if project code changes.
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function RunAuthorization({
  workflow,
  repair,
  root,
  capabilities,
  onAutoChecks,
  onBudget,
}: {
  workflow: Workflow;
  repair?: Run;
  root: string;
  capabilities: string[];
  onAutoChecks?: (enabled: boolean) => void;
  onBudget?: (budget: RunBudget) => void;
}) {
  const { definition, version } = workflow;
  const { limits, nodes, engineering } = definition;
  const checks = nodes.filter((node) => node.kind === 'command');
  const usesCodex = checks.length !== nodes.length;
  const writers = nodes
    .filter(
      (node) =>
        node.kind === 'work' ||
        (node.kind === 'improve' && engineering?.length),
    )
    .map((node) =>
      node.kind === 'improve'
        ? `${node.name} (${engineering?.join(', ')})`
        : node.name,
    );
  const approvals = stageNames(
    nodes.filter(
      (node) => node.approval && !(definition.cycle && node.kind === 'command'),
    ),
  );
  return (
    <div className="wf-stack wf-authorization">
      <div>
        <strong>
          {definition.name} · v{version}
        </strong>
        <code>Host · {root}</code>
      </div>
      {repair && <RepairScope run={repair} />}
      <Disclosure
        title={
          <>
            <span>{definition.scope ? 'Goal & scope' : 'Goal'}</span>
            <span className="wf-authorization-preview" aria-hidden="true">
              {definition.objective}
            </span>
          </>
        }
      >
        <p>{definition.objective}</p>
        {definition.scope && (
          <p>
            <strong>Scope</strong> · {definition.scope}
          </p>
        )}
      </Disclosure>
      {definition.cycle && (
        <BudgetFields
          initial={initialBudget(definition, repair)}
          repair={repair}
          change={onBudget}
        />
      )}
      <div className="wf-auth-summary">
        <dl className="info-list">
          {!definition.cycle && (
            <>
              <dt>Run limits</dt>
              <dd>
                Up to {quantity(limits.iterations, 'iteration')} ·{' '}
                {duration(limits.seconds)} total
              </dd>
            </>
          )}
          {usesCodex && (
            <>
              <dt>Model</dt>
              <dd>
                {definition.model || 'Codex default'}
                {definition.reasoningEffort &&
                  ` · ${definition.reasoningEffort} reasoning`}
              </dd>
              <dt>Agent edits</dt>
              <dd>{writers.join(', ') || 'Read-only'}</dd>
            </>
          )}
          <dt>Git</dt>
          <dd>
            {definition.localCommit
              ? 'Verified local commits · No push'
              : 'No commits or pushes'}
          </dd>
          {!checks.length && (
            <>
              <dt>Checks</dt>
              <dd>
                {nodes.some(
                  (n) => n.kind === 'verify' || n.kind === 'review',
                ) && 'Read-only review · '}
                No host commands
              </dd>
            </>
          )}
          {approvals && (
            <>
              <dt>Approval required</dt>
              <dd>{approvals}</dd>
            </>
          )}
          {definition.autoImprove && (
            <>
              <dt>Prompt edits</dt>
              <dd>Automatic · Selection, retrospective, handoff</dd>
            </>
          )}
        </dl>
      </div>
      {checks.length > 0 && (
        <HostChecks
          checks={checks}
          cycle={definition.cycle}
          change={onAutoChecks}
        />
      )}
      {usesCodex && <p>Codex may send project data to your provider.</p>}
      <Disclosure title="Run details">
        {definition.cycle && checks.length > 0 && (
          <p>Host checks · {stageNames(checks)}</p>
        )}
        <p>
          Stop after{' '}
          {quantity(
            limits.failures,
            definition.cycle ? 'execution failure' : 'failure',
          )}{' '}
          total or {limits.consecutive} in a row.{' '}
          {definition.cycle ? (
            'Failed checks use the repair budget. AXV pauses if repairs stall.'
          ) : (
            <>Allow {quantity(limits.rework, 'rework cycle')} per iteration.</>
          )}
        </p>
        <p>Runs in the background. Waiting counts toward total time.</p>
        {!definition.autoImprove && <p>Prompt edits require review.</p>}
        {capabilities.length > 0 && <p>{capabilities.join(' · ')}</p>}
      </Disclosure>
    </div>
  );
}

export function useAuthorizeRun({
  desktop,
  project,
  workflow,
  repair,
  capabilities,
  execute,
  started,
  refresh,
}: {
  desktop: DesktopAPI;
  project?: Project;
  workflow?: Workflow;
  repair?: Run;
  capabilities: string[];
  execute: ReturnType<typeof useOperation>['execute'];
  started: (run: Run) => void;
  refresh: () => void;
}) {
  const request = useRef<{
    version: number;
    id: string;
    workflowId: string;
    repairOf?: string;
    autoChecks: boolean;
    budgetKey: string;
  } | null>(null);
  const opening = useRef(false);
  return function start() {
    if (!workflow || !project || opening.current) return;
    const { version } = workflow;
    opening.current = true;
    void (async () => {
      let autoChecks = false;
      let budget = workflow.definition.cycle
        ? initialBudget(workflow.definition, repair)
        : undefined;
      try {
        const answer = await desktop.dialog({
          title: repair ? 'Continue repair?' : 'Start workflow?',
          size: 'wide',
          showIcon: false,
          message: (
            <RunAuthorization
              workflow={workflow}
              repair={repair}
              root={project.rootPath}
              capabilities={capabilities}
              onBudget={(value) => {
                budget = value;
              }}
              onAutoChecks={(enabled) => {
                autoChecks = enabled;
              }}
            />
          ),
          buttons: [
            { label: 'Cancel', value: 'cancel', cancel: true, default: true },
            { label: 'Authorize and start', value: 'start' },
          ],
        });
        if (answer?.button !== 'start') return;
        const budgetKey = JSON.stringify(budget ?? null);
        if (
          request.current?.version !== version ||
          request.current.workflowId !== workflow.id ||
          request.current.repairOf !== repair?.id ||
          request.current.autoChecks !== autoChecks ||
          request.current.budgetKey !== budgetKey
        )
          request.current = {
            version,
            workflowId: workflow.id,
            repairOf: repair?.id,
            autoChecks,
            budgetKey,
            id: crypto.randomUUID(),
          };
        const reqId = request.current.id;
        execute('Starting run…', async (signal) => {
          try {
            const result = await workflowsAPI.start(
              workflow,
              reqId,
              autoChecks,
              repair?.id,
              budget,
            );
            request.current = null;
            if (!signal.aborted) started(result);
          } catch (error) {
            if (error instanceof APIError && error.status < 500)
              request.current = null;
            refresh();
            throw error;
          }
        });
      } finally {
        opening.current = false;
      }
    })();
  };
}
