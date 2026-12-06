import { MachineSettings } from './MachineSettings';
import type { Machine, Volume } from '../../../shared/domains/machines/api';
import type { ComputeSnapshot } from '../../../shared/domains/machines/compute-store';
import {
  humanize,
  operationPhase,
} from '../../../shared/domains/machines/presentation';

export function MachineInspectorDetails({
  machine,
  snapshot,
  volume,
  active,
  connected,
  onSaved,
}: {
  machine: Machine;
  snapshot: ComputeSnapshot;
  volume?: Volume;
  active: boolean;
  connected: boolean;
  onSaved: () => void;
}) {
  const recent = snapshot.operations
    .filter(
      (op) => op.machineId === machine.id || op.locks?.includes(machine.id),
    )
    .slice(0, 10);
  return (
    <>
      <details className="machines-technical">
        <summary className="ns-disclosure">Configuration</summary>
        <div className="machines-inspector-panel">
          <dl className="info-list machines-details machines-summary-grid">
            <div>
              <dt>VM type</dt>
              <dd>{humanize(machine.spec.kind)}</dd>
            </div>
            <div>
              <dt>Provider</dt>
              <dd>{humanize(machine.spec.provider)}</dd>
            </div>
            <div>
              <dt>Resources</dt>
              <dd>
                {machine.spec.resources.cpus} CPU ·{' '}
                {machine.spec.resources.memoryMiB} MiB memory
              </dd>
            </div>
            <div>
              <dt>Storage</dt>
              <dd>
                {machine.spec.resources.diskGiB} GiB root ·{' '}
                {machine.spec.projectGiB} GiB project
              </dd>
            </div>
            <div>
              <dt>Project volume</dt>
              <dd>{volume?.name || machine.spec.volumeId || 'Detached'}</dd>
            </div>
            <div>
              <dt>Retention</dt>
              <dd>
                {machine.spec.retainVolume
                  ? 'Keep project volume after deletion'
                  : 'Delete project volume with VM'}
              </dd>
            </div>
          </dl>
          <MachineSettings
            key={machine.id}
            machine={machine}
            machines={snapshot.machines}
            info={snapshot.info}
            active={active}
            operations={snapshot.operations}
            unavailable={!connected}
            onSaved={onSaved}
          />
        </div>
      </details>
      <details className="machines-technical">
        <summary className="ns-disclosure">Recent operations</summary>
        <div className="machines-inspector-panel">
          {recent.length ? (
            <div className="machines-operations-list">
              {recent.map((op) => {
                const phase = operationPhase(op);
                return (
                  <p
                    key={op.id}
                    className="machines-operation-item"
                    data-status={op.status}
                  >
                    {humanize(op.action)} · {humanize(op.status)}
                    {phase && ` · ${phase}`}
                    {op.error && (
                      <span className="machines-failure"> — {op.error}</span>
                    )}
                  </p>
                );
              })}
            </div>
          ) : (
            <p className="fine-print">No operations for this VM yet.</p>
          )}
        </div>
      </details>
      <details className="machines-technical">
        <summary className="ns-disclosure">Technical details</summary>
        <div className="machines-inspector-panel">
          <dl className="info-list machines-details machines-tech-list">
            <dt>VM ID</dt>
            <dd>
              <code>{machine.id}</code>
            </dd>
            <dt>Host</dt>
            <dd>
              <code>{machine.hostId}</code>
            </dd>
            <dt>Desired state</dt>
            <dd>{humanize(machine.desired)}</dd>
            <dt>Revision</dt>
            <dd>{machine.revision}</dd>
            <dt>Image</dt>
            <dd>
              <code>{machine.spec.imageId}</code>
            </dd>
            {machine.reason && (
              <>
                <dt>Provider observation</dt>
                <dd>{machine.reason}</dd>
              </>
            )}
          </dl>
        </div>
      </details>
    </>
  );
}
