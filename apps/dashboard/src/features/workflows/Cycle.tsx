import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { useSharedDesktopAttention } from '../../shared/desktop/DesktopAttentionContext';
import {
  confirmDialog,
  useDirtyCloseGuard,
} from '../../shared/desktop/dialogs';
import type { Project } from '../../shared/domains/projects/api';
import { workflowsAPI } from './api';
import { useAuthorizeRun } from './authorization';
import { CycleStatus, RunTime } from './StageProgress';
import { confirmHostCheck } from './ReviewCheck';
import { Notice, useOperation, useUnsavedChanges } from './common';
import { CycleSettings, CycleSteps, promptDraft } from './CycleEditors';
import type { PromptDraft } from './CycleEditors';
import {
  CycleGraph,
  CycleHandoff,
  NextPrompt,
  CycleExcerpt,
} from './CycleGraph';
import { CycleIcon, Glyph } from './CycleIcon';
import { CycleBase, CycleProject, CycleRegistration } from './CycleProject';
import {
  cycleWithDesign,
  cycleMode,
  projectCycle,
  projectCycles,
  sameDefinition,
  shouldShowHandoff,
  withPrompt,
} from './cycle-model';
import { isTerminal, quantity } from './model';
import type { Catalog, Definition, Run, Summary, Workflow } from './types';
import { useRun } from './useRun';

interface Props extends Pick<AppWindowProps, 'desktop' | 'window'>, Catalog {
  projects: Project[];
  initialProjectId?: string;
  selected: string;
  active: boolean;
  error?: string;
  save: (w: Workflow) => void;
  registered: (project: Project) => void;
  refresh: () => void;
  showAdvanced: (projectId: string, workflowId: string) => void;
  showRun: (run: Summary) => void;
}

const discard = {
  title: 'Discard unsaved changes?',
  message: 'Your unsaved cycle settings or prompt edits will be lost.',
  confirmLabel: 'Discard',
  defaultButton: 'cancel',
} as const;

type Screen =
  | {
      kind: 'settings';
      base?: Workflow;
      definition: Definition;
      generated?: boolean;
    }
  | { kind: 'steps'; draft: PromptDraft }
  | { kind: 'handoff' | 'brief'; number: number; runId: string };

export function Cycle({
  desktop,
  window,
  projects,
  workflows,
  templates,
  capabilities,
  initialProjectId,
  selected,
  active,
  error: catalogError,
  save,
  registered,
  refresh,
  showAdvanced,
  showRun,
}: Props) {
  const [projectId] = useState(
    () =>
      initialProjectId ??
      workflows.find((w) => w.id === selected && w.definition.cycle)
        ?.projectId ??
      workflows.find(
        (w) =>
          w.definition.cycle &&
          !w.archived &&
          projects.some((p) => p.id === w.projectId) &&
          w.latest &&
          !isTerminal(w.latest.status),
      )?.projectId ??
      projects[0]?.id ??
      '',
  );
  const project = projects.find((p) => p.id === projectId);
  const cycles = project ? projectCycles(workflows, projectId) : [];
  const workflow = project && projectCycle(workflows, selected, projectId);
  const latest = workflow?.latest;
  const {
    run,
    readError,
    refresh: refreshRun,
    accept,
    loadIteration,
  } = useRun(latest?.id ?? '', active);
  const { refresh: refreshAttention } = useSharedDesktopAttention();
  const { error, execute, busy, cancel, setError } = useOperation();
  const [screen, setScreen] = useState<Screen>();
  const [dismissed, setDismissed] = useState('');
  const content = useRef<HTMLDivElement>(null);
  const template = templates.find((t) => t.cycle);
  const settings = screen?.kind === 'settings' ? screen : undefined;
  const draft = screen?.kind === 'steps' ? screen.draft : undefined;
  const setup = !!settings || (!workflow && !draft);
  const base = draft?.workflow ?? settings?.base;
  const definition =
    settings?.definition ??
    draft?.workflow.definition ??
    workflow?.definition ??
    template;
  const dirty =
    (!!settings &&
      (!sameDefinition(
        settings.definition,
        settings.base?.definition ?? template,
      ) ||
        !!settings.generated)) ||
    (!!draft &&
      (draft.suggestion !== undefined ||
        draft.workflow.definition.nodes.find((n) => n.id === draft.id)
          ?.prompt !== draft.value));
  const stale =
    !!(draft || settings) &&
    (base?.version !== workflow?.version || base?.id !== workflow?.id);
  useDirtyCloseGuard(desktop, window.id, dirty || !!busy, discard);
  useUnsavedChanges(dirty);

  const summary = run ?? latest;
  const terminal = !summary || isTerminal(summary.status);
  const status = summary?.status ?? (workflow?.enabled ? 'ready' : 'disabled');
  const current = run?.iterations.at(-1);
  const handoffKey = run?.id + '-' + current?.number;
  const handoff =
    screen?.kind === 'handoff' || screen?.kind === 'brief'
      ? run?.id === screen.runId &&
        run.iterations.find((it) => it.number === screen.number)
      : !screen && run && handoffKey !== dismissed && shouldShowHandoff(run)
        ? current
        : undefined;
  const disabled = !!busy || !!catalogError || stale || !project;
  const retry = () => {
    refresh();
    refreshRun();
  };
  const repair =
    run?.canRepair && run.version === workflow?.version ? run : undefined;
  const start = useAuthorizeRun({
    repair,
    desktop,
    project,
    workflow,
    capabilities,
    execute,
    refresh,
    started: (result: Run) => {
      if (workflow) save({ ...workflow, latest: result });
      accept(result);
      setScreen(undefined);
      refreshAttention();
    },
  });

  const focusOnTransition = useRef(false);

  function go(next?: Screen) {
    setScreen(next);
    setError('');
    if (!next && handoff) setDismissed(run?.id + '-' + handoff.number);
    focusOnTransition.current = true;
  }

  useLayoutEffect(() => {
    if (!focusOnTransition.current) return;
    focusOnTransition.current = false;
    if (!content.current) return;
    content.current.scrollTop = 0;
    const target =
      screen?.kind === 'steps'
        ? '[aria-pressed="true"]'
        : screen?.kind === 'settings'
          ? 'textarea'
          : screen?.kind === 'brief'
            ? '.cycle-current button'
            : screen?.kind === 'handoff'
              ? '.cycle-leaf button'
              : '.cycle-node';
    content.current
      .querySelector<HTMLElement>(target)
      ?.focus({ preventScroll: true });
  }, [screen, dismissed]);

  async function leave(action: () => void) {
    if (busy || (dirty && !(await confirmDialog(desktop, discard)))) return;
    action();
  }

  function edit(id: string) {
    if (workflow)
      void leave(() => go({ kind: 'steps', draft: promptDraft(workflow, id) }));
  }

  function suggest() {
    if (!definition || disabled) return;
    const goal = definition.objective.trim();
    execute('Codex is reading this project…', async (signal) => {
      const response = await workflowsAPI.design(
        draft
          ? {
              projectId,
              goal,
              definition: withPrompt(definition, draft.id, draft.value),
              nodeId: draft.id,
              feedback:
                'Tailor only the prompt to this project. Keep the responsibility, scope and checks unchanged.',
            }
          : {
              projectId,
              goal,
              cycle: true,
              model: definition.model,
              reasoningEffort: definition.reasoningEffort,
            },
        signal,
      );
      if (signal.aborted) return;
      if (draft) {
        const node = response.nodes.find((n) => n.id === draft.id);
        if (!node?.prompt.trim())
          throw new Error('Codex did not return a prompt for this stage.');
        setScreen({
          kind: 'steps',
          draft: { ...draft, saved: false, suggestion: node.prompt },
        });
      } else {
        if (!response.cycle)
          throw new Error(
            'The proposed workflow does not preserve the fixed cycle.',
          );
        setScreen({
          kind: 'settings',
          generated: true,
          definition: cycleWithDesign(definition, response, goal),
        });
      }
    });
  }

  function persist() {
    if (!definition || disabled) return;
    execute('Saving cycle…', async (signal) => {
      const updated = await workflowsAPI.save({
        id: workflow?.id,
        version: workflow?.version,
        projectId,
        enabled: workflow?.enabled ?? true,
        archived: false,
        definition: draft
          ? withPrompt(
              definition,
              draft.id,
              (draft.suggestion ?? draft.value).trim(),
            )
          : { ...definition, objective: definition.objective.trim() },
        reason: draft
          ? `Edited ${draft.id} prompt`
          : workflow
            ? 'Updated cycle settings'
            : settings?.generated
              ? 'Created AI-designed cycle'
              : 'Created project cycle',
      });
      if (signal.aborted) return;
      save(updated);
      if (draft)
        setScreen({
          kind: 'steps',
          draft: { ...promptDraft(updated, draft.id), saved: true },
        });
      else go();
    });
  }

  const confirming = useRef(false);

  function control(action: 'pause' | 'resume' | 'approve') {
    if (!run || confirming.current) return;
    const send = () =>
      execute('Updating cycle…', async (signal) => {
        try {
          const updated = await workflowsAPI.control(run, action);
          if (signal.aborted) return;
          accept(updated);
          refreshAttention();
        } catch (failure) {
          retry();
          throw failure;
        }
      });
    if (action !== 'approve') return send();
    confirming.current = true;
    void confirmHostCheck(desktop, run)
      .then((ok) => ok && send())
      .finally(() => (confirming.current = false));
  }

  const advanced = () =>
    void leave(() => showAdvanced(projectId, workflow?.id ?? ''));
  const showHandoff = (number: number) => {
    if (!run) return;
    void loadIteration(number);
    go({ kind: 'handoff', number, runId: run.id });
  };
  const details = () => summary && void leave(() => showRun(summary));
  const showSettings = () =>
    definition &&
    void leave(() =>
      go({
        kind: 'settings',
        base: workflow,
        definition: workflow?.definition ?? definition,
      }),
    );
  const problem =
    error ||
    (stale
      ? 'This cycle changed in another window. Your draft is preserved. Reopen the latest version before saving.'
      : '') ||
    ((catalogError || readError) &&
      `${catalogError || readError} Retained information may be stale.`);
  const showControls = workflow && !setup;
  const visibleDefinition =
    !terminal && !draft ? (run?.definition ?? definition) : definition;

  return (
    <>
      <div className="cycle-top">
        <CycleProject
          desktop={desktop}
          projects={projects}
          project={project}
          cycles={cycles}
          selectedCycleId={workflow?.id}
          busy={!!busy}
          select={(id) =>
            void leave(() =>
              desktop.updateWindowState(window.id, {
                projectId: id,
                workflowId: '',
                previousProjectId: id ? '' : projectId,
              }),
            )
          }
          selectCycle={(workflowId) =>
            void leave(() =>
              desktop.updateWindowState(window.id, { workflowId }),
            )
          }
          settings={
            !definition
              ? undefined
              : setup
                ? () => content.current?.querySelector('textarea')?.focus()
                : showSettings
          }
        />
        {showControls && (
          <div className="cycle-actions">
            <CycleStatus run={run} status={status} />
            {terminal ? (
              <Button
                primary
                disabled={
                  disabled || dirty || !workflow.enabled || (!!latest && !run)
                }
                onClick={start}
              >
                <Glyph name="start" />
                {repair ? 'Continue repair' : 'Start run'}
              </Button>
            ) : status === 'running' || status === 'paused' ? (
              <Button
                disabled={
                  !run || !!readError || !!run.stop || !!busy || !!catalogError
                }
                onClick={() =>
                  control(status === 'paused' ? 'resume' : 'pause')
                }
              >
                <Glyph name={status === 'paused' ? 'start' : 'pause'} />
                {status === 'paused'
                  ? 'Resume'
                  : run?.stop
                    ? run.stop === 'pause'
                      ? 'Pausing…'
                      : 'Stopping…'
                    : 'Pause'}
              </Button>
            ) : run &&
              status === 'approval' &&
              run.definition.nodes[run.index]?.kind === 'command' ? (
              <Button
                primary
                disabled={!!busy || !!readError || !!catalogError}
                onClick={() => control('approve')}
              >
                Review check
              </Button>
            ) : (
              <Button primary disabled={!!busy} onClick={details}>
                Review run
              </Button>
            )}
          </div>
        )}
      </div>
      <Notice
        error={problem}
        busy={busy || (latest && !run ? 'Loading run…' : '')}
        onCancel={busy.startsWith('Codex') ? cancel : undefined}
      />
      <div className="cycle-view" ref={content}>
        <div className="cycle-surface">
          {!project ? (
            <CycleRegistration
              hasProjects={!!projects.length}
              busy={!!busy}
              execute={execute}
              resetError={() => setError('')}
              registered={registered}
              onCancel={
                projects.some(
                  (p) => p.id === window.viewState.previousProjectId,
                )
                  ? () =>
                      desktop.updateWindowState(window.id, {
                        projectId: window.viewState.previousProjectId,
                        previousProjectId: '',
                      })
                  : undefined
              }
            />
          ) : !definition ? (
            <div className="wf-empty">
              <CycleIcon name="folder" />
              <h2>Cycle unavailable</h2>
              <p>Refresh to load the project cycle template.</p>
              <Button onClick={retry}>Refresh workflows</Button>
            </div>
          ) : setup ? (
            <CycleSettings
              active={active}
              project={project}
              definition={definition}
              generated={!!settings?.generated}
              saved={!!workflow}
              update={(patch) => {
                if (!busy)
                  setScreen({
                    kind: 'settings',
                    base: settings ? settings.base : workflow,
                    definition:
                      settings?.generated &&
                      patch.objective !== undefined &&
                      template
                        ? cycleWithDesign(definition, template, patch.objective)
                        : { ...definition, ...patch },
                    generated:
                      settings?.generated && patch.objective === undefined,
                  });
              }}
              busy={!!busy}
              disabled={disabled}
              onSave={persist}
              onSuggest={suggest}
              onCancel={() => void leave(() => go())}
            />
          ) : handoff && run ? (
            screen?.kind === 'brief' ? (
              <NextPrompt
                iteration={handoff}
                edit={edit}
                back={() => showHandoff(handoff.number)}
              />
            ) : (
              <CycleHandoff
                key={handoff.number}
                desktop={desktop}
                showHandoff={showHandoff}
                run={run}
                iteration={handoff}
                edit={edit}
                viewPrompt={() =>
                  go({ kind: 'brief', number: handoff.number, runId: run.id })
                }
              />
            )
          ) : (
            <>
              <div className="cycle-current">
                <div className="cycle-current-head">
                  <div className="wf-grow">
                    <span className="cycle-label">
                      {summary
                        ? `Iteration ${summary.iteration} of ${run?.budget?.iterations ?? run?.definition.limits.iterations ?? definition.limits.iterations}`
                        : `Project goal · Up to ${quantity(definition.limits.iterations, 'iteration')}`}
                    </span>
                    <CycleExcerpt
                      title
                      text={current?.objective || definition.objective}
                    />
                  </div>
                  {draft ? (
                    <Button
                      disabled={!!busy}
                      onClick={() => void leave(() => go())}
                    >
                      <Glyph name="back" />
                      Back to cycle
                    </Button>
                  ) : (
                    summary && <RunTime run={summary} />
                  )}
                </div>
                {current?.rationale && !draft && (
                  <details className="cycle-topic" key={current.number}>
                    <summary>Why this topic</summary>
                    <p>{current.rationale}</p>
                  </details>
                )}
              </div>
              {draft ? (
                <CycleSteps
                  project={project}
                  run={run}
                  draft={draft}
                  busy={!!busy}
                  disabled={disabled}
                  onSave={persist}
                  onSuggest={suggest}
                  change={(next) => setScreen({ kind: 'steps', draft: next })}
                  edit={edit}
                />
              ) : (
                <CycleGraph
                  desktop={desktop}
                  definition={visibleDefinition ?? definition}
                  run={run}
                  edit={edit}
                  showHandoff={showHandoff}
                />
              )}
            </>
          )}
        </div>
      </div>
      <CycleBase
        modeText={
          setup
            ? 'No push'
            : handoff
              ? `Iteration ${handoff.number} · Handoff`
              : cycleMode(visibleDefinition, !terminal && run?.autoChecks)
        }
        showBack={!!handoff}
        showDetails={!!summary}
        showRefresh={!!(catalogError || readError)}
        busy={!!busy}
        project={project}
        projects={projects}
        onBack={() => go()}
        onDetails={details}
        onAdvanced={advanced}
        onRefresh={retry}
      />
    </>
  );
}
