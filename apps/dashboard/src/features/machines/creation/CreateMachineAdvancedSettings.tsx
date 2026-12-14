import type { Dispatch } from 'react';
import {
  Button,
  Checkbox,
  Field,
  IconButton,
  Select,
} from '@cofy-x/axv-nextstep';
import type { Resources, Volume } from '../../../shared/domains/machines/api';
import type { CreateMachineFormAction } from './create-machine-state';

export function CreateMachineAdvancedSettings({
  locked,
  kind,
  ttl,
  cpus,
  memoryMiB,
  diskGiB,
  projectGiB,
  minimumRoot,
  capacity,
  volumeId,
  volume,
  volumes,
  availableVolumes,
  selectedVolumeAvailable,
  selectedVolumeChanged,
  retainVolume,
  refreshing,
  onRefresh,
  dispatch,
}: {
  locked: boolean;
  kind: 'development' | 'task';
  ttl: string;
  cpus: string;
  memoryMiB: string;
  diskGiB: string;
  projectGiB: string;
  minimumRoot: number;
  capacity?: Resources;
  volumeId: string;
  volume?: Volume;
  volumes: Volume[];
  availableVolumes: Volume[];
  selectedVolumeAvailable: boolean;
  selectedVolumeChanged: boolean;
  retainVolume: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  dispatch: Dispatch<CreateMachineFormAction>;
}) {
  return (
    <details className="machines-create-advanced">
      <summary className="ns-disclosure">Advanced</summary>
      <div className="machines-create-settings">
        {kind === 'task' && (
          <Field
            label="Auto-delete after (minutes)"
            type="number"
            min={1}
            max={43200}
            disabled={locked}
            required
            value={ttl}
            onChange={(event) =>
              dispatch({
                type: 'setField',
                field: 'ttl',
                value: event.target.value,
              })
            }
          />
        )}
        <fieldset disabled={locked}>
          <legend>Resources</legend>
          <div className="machines-resource-fields">
            <Field
              label="CPUs"
              type="number"
              min={1}
              max={capacity?.cpus}
              value={cpus}
              required
              onChange={(event) =>
                dispatch({
                  type: 'setField',
                  field: 'cpus',
                  value: event.target.value,
                })
              }
            />
            <Field
              label="Memory (MiB)"
              type="number"
              min={128}
              max={capacity?.memoryMiB}
              value={memoryMiB}
              required
              onChange={(event) =>
                dispatch({
                  type: 'setField',
                  field: 'memoryMiB',
                  value: event.target.value,
                })
              }
            />
            <Field
              label="Root disk (GiB)"
              type="number"
              min={minimumRoot}
              max={capacity?.diskGiB}
              value={diskGiB}
              required
              onChange={(event) =>
                dispatch({
                  type: 'setField',
                  field: 'diskGiB',
                  value: event.target.value,
                })
              }
            />
          </div>
        </fieldset>
        <fieldset disabled={locked}>
          <legend>Project storage</legend>
          <Select
            label="Project volume"
            value={volumeId}
            onChange={(event) => {
              const next = volumes.find(
                (item) => item.id === event.target.value,
              );
              dispatch({
                type: 'setVolume',
                volumeId: event.target.value,
                volume: next,
              });
            }}
          >
            <option value="">New project volume</option>
            {volumeId && !selectedVolumeAvailable && (
              <option value={volumeId}>
                {volume?.name || volumeId} · unavailable
              </option>
            )}
            {!!availableVolumes.length && (
              <optgroup label="Existing volumes">
                {availableVolumes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name || item.id} · {item.sizeGiB} GiB
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
          <Field
            label="Project disk (GiB)"
            type="number"
            min={1}
            max={capacity?.diskGiB}
            disabled={!!volumeId}
            value={projectGiB}
            required
            onChange={(event) =>
              dispatch({
                type: 'setField',
                field: 'projectGiB',
                value: event.target.value,
              })
            }
          />
          {kind === 'task' && !volumeId && (
            <Checkbox
              label="Keep project volume after VM deletion"
              checked={retainVolume}
              onChange={(event) =>
                dispatch({
                  type: 'setRetainVolume',
                  retainVolume: event.target.checked,
                })
              }
            />
          )}
          {selectedVolumeChanged && volume && (
            <Button
              onClick={() => dispatch({ type: 'applyVolumeCurrent', volume })}
            >
              Use Current
            </Button>
          )}
        </fieldset>
        <IconButton
          icon="refresh"
          label="Check Host"
          disabled={refreshing}
          onClick={onRefresh}
        />
      </div>
    </details>
  );
}
