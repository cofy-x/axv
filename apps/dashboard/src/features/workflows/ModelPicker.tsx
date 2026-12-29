import { Select } from '@cofy-x/axv-nextstep';
import { usePollingResource } from '../../shared/api/usePollingResource';
import { workflowsAPI } from './api';
import type { ModelSettings } from './types';

export function ModelPicker({
  value: { model = '', reasoningEffort = '' },
  update,
  disabled,
}: {
  value: ModelSettings;
  update: (value: ModelSettings) => void;
  disabled?: boolean;
}) {
  const { value, error, loading } = usePollingResource(
    workflowsAPI.models,
    true,
  );
  const models = value?.models ?? [];
  const selected = models.find((item) => item.id === model);
  const efforts = selected?.efforts ?? [];
  return (
    <div className="wf-stack">
      <div className="wf-columns">
        <Select
          label="Model"
          value={model}
          disabled={disabled || (!model && !models.length)}
          onChange={(event) =>
            update({ model: event.currentTarget.value, reasoningEffort: '' })
          }
        >
          <option value="">Codex default</option>
          {model && !selected && <option value={model}>{model}</option>}
          {models.map(({ id, name }) => (
            <option key={id} value={id}>
              {name || id}
            </option>
          ))}
        </Select>
        <Select
          label="Reasoning"
          value={reasoningEffort}
          disabled={disabled || (!reasoningEffort && !efforts.length)}
          onChange={(event) =>
            update({ model, reasoningEffort: event.currentTarget.value })
          }
        >
          <option value="">Default</option>
          {reasoningEffort && !efforts.includes(reasoningEffort) && (
            <option value={reasoningEffort}>{reasoningEffort}</option>
          )}
          {efforts.map((level) => (
            <option key={level} value={level}>
              {level.charAt(0).toUpperCase() + level.slice(1)}
            </option>
          ))}
        </Select>
      </div>
      {!loading && (error || !models.length) ? (
        <p className="wf-hint">Codex model list unavailable.</p>
      ) : !loading &&
        ((model && !selected) ||
          (reasoningEffort && !efforts.includes(reasoningEffort))) ? (
        <p className="wf-hint">
          Codex doesn’t list this model or reasoning level.
        </p>
      ) : null}
    </div>
  );
}
