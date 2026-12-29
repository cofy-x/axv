import { Checkbox, TextArea } from '@cofy-x/axv-nextstep';
import { Lines, NumberField } from './common';
import { withTrustedCheck, updateTrustedCheck } from './cycle-model';
import type { Definition } from './types';

export function Policy({
  definition,
  update,
}: {
  definition: Definition;
  update: (value: Partial<Definition>) => void;
}) {
  const { limits, engineering = [], nodes } = definition;
  const trusted = nodes.find((n) => n.id === 'test');
  return (
    <div className="wf-stack">
      <h3>Run limits</h3>
      <div className="wf-columns">
        {(
          [
            ['iterations', 'Maximum iterations', 1, 100],
            ['seconds', 'Maximum elapsed seconds', 1, 2592000],
            [
              'failures',
              definition.cycle ? 'Execution failures' : 'Maximum failures',
              1,
              100,
            ],
            ['consecutive', 'Consecutive failures', 1, 100],
            [
              'rework',
              definition.cycle ? 'Shared repairs' : 'Rework cycles',
              0,
              definition.cycle ? 100 : 10,
            ],
          ] as const
        ).map(([id, title, min, max]) => (
          <NumberField
            key={id}
            label={title}
            min={min}
            max={max}
            value={limits[id]}
            onChange={(v) => update({ limits: { ...limits, [id]: v } })}
          />
        ))}
      </div>
      <p className="wf-hint">
        {definition.cycle && 'Defaults for new runs. '}
        No cost or token cap.
      </p>
      {definition.cycle && (
        <>
          <Checkbox
            checked={!!definition.localCommit}
            onChange={(e) => update({ localCommit: e.currentTarget.checked })}
          >
            Commit verified changes locally
          </Checkbox>
          <Checkbox
            checked={!!trusted}
            onChange={(e) =>
              update({
                nodes: withTrustedCheck(nodes, e.currentTarget.checked),
              })
            }
          >
            Run a trusted check twice
          </Checkbox>
          {trusted && (
            <div className="wf-stack wf-caution">
              <p>
                Runs with your host permissions after implementation and
                refinement. Use a command that leaves files unchanged.
              </p>
              <Lines
                label="Executable and arguments · one per line"
                values={trusted.command}
                onChange={(command) =>
                  update({ nodes: updateTrustedCheck(nodes, { command }) })
                }
              />
              <TextArea
                label="Acceptance criteria"
                rows={2}
                value={trusted.criteria}
                onChange={(e) =>
                  update({
                    nodes: updateTrustedCheck(nodes, {
                      criteria: e.currentTarget.value,
                    }),
                  })
                }
              />
            </div>
          )}
        </>
      )}
      <h3>Project engineering</h3>
      <p>Apply and recheck fixes in the selected categories.</p>
      {[
        'P0 · Correctness and reliability',
        'P1 · Reusable engineering improvements',
        'P2 · Optional or exploratory changes',
      ].map((text) => {
        const id = text.slice(0, 2);
        return (
          <Checkbox
            key={id}
            checked={engineering?.includes(id) ?? false}
            onChange={(e) =>
              update({
                engineering: e.currentTarget.checked
                  ? [...(engineering ?? []), id]
                  : engineering.filter((v) => v !== id),
              })
            }
          >
            {text}
          </Checkbox>
        );
      })}
      <h3>Workflow improvements</h3>
      <Checkbox
        checked={definition.autoImprove}
        onChange={(e) => update({ autoImprove: e.currentTarget.checked })}
      >
        Auto-update selection, retrospective and handoff prompts
      </Checkbox>
      <p className="wf-hint">
        Other edits need review. Limits, approvals and commands stay fixed.
      </p>
    </div>
  );
}
