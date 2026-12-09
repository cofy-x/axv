import { PixelIcon } from '@cofy-x/axv-nextstep';
import type { ReactNode } from 'react';
import { MachineExpiry } from '../MachineActions';
import type { Machine } from '../../../shared/domains/machines/api';
import {
  humanize,
  machineGuestStatus,
} from '../../../shared/domains/machines/presentation';

export function MachineInspectorHero({
  machine,
  transition,
  children,
}: {
  machine: Machine;
  transition?: string;
  children: ReactNode;
}) {
  const guestStatus = machineGuestStatus(machine);
  return (
    <section
      className="machines-inspector-hero"
      data-status={transition ? 'transitioning' : machine.status}
    >
      <header className="machines-section-heading machines-inspector-heading">
        <div className="machines-inspector-identity">
          <PixelIcon name="virtual-machine" size={44} />
          <div>
            <h2
              className="machines-inspector-status"
              data-status={transition ? 'transitioning' : machine.status}
              aria-live="polite"
            >
              {transition || humanize(machine.status)}
            </h2>
            <p className="machines-inspector-specs">
              {machine.spec.resources.cpus} CPU ·{' '}
              {machine.spec.resources.memoryMiB} MiB ·{' '}
              {machine.spec.resources.diskGiB} GiB root ·{' '}
              {machine.spec.projectGiB} GiB project
            </p>
            {!transition && guestStatus && (
              <p className="machines-form-help">{guestStatus}</p>
            )}
            <MachineExpiry expiresAt={machine.expiresAt} />
          </div>
        </div>
      </header>
      <div className="machines-inspector-actions">{children}</div>
    </section>
  );
}
