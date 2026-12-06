import type { RefObject } from 'react';
import { Button } from '@cofy-x/axv-nextstep';
import type { GuestTerminal } from '../../../shared/domains/machines/api';
import { guestTerminalLabel } from '../../../shared/domains/machines/open-terminal';
import { humanize } from '../../../shared/domains/machines/presentation';

export function MachineInspectorTerminals({
  error,
  terminals,
  terminalDetails,
  active,
  openSession,
}: {
  error?: string;
  terminals: GuestTerminal[];
  terminalDetails: RefObject<HTMLDetailsElement | null>;
  active: boolean;
  openSession: (session: GuestTerminal) => void;
}) {
  return (
    <>
      {error && (
        <p className="machines-error" role="alert">
          Guest terminals could not be listed. {error}
        </p>
      )}
      <details
        ref={terminalDetails}
        hidden={!terminals.length}
        inert={!terminals.length}
        className="machines-technical"
      >
        <summary className="ns-disclosure">Guest terminals</summary>
        <div className="machines-inspector-panel">
          <p className="fine-print">
            Closing a terminal window detaches it. Stopping the VM ends its
            running sessions.
          </p>
          <div className="machines-session-list">
            {terminals.map((session) => {
              const title = guestTerminalLabel(session);
              const running = session.status === 'running';
              const label = running ? 'Resume' : 'Open';
              return (
                <div
                  key={session.id}
                  className="machines-session"
                  data-running={running ? 'true' : 'false'}
                >
                  <div className="machines-session-label">
                    <strong>{title}</strong>
                    {!running && (
                      <span className="machines-session-state">
                        {' '}
                        · {humanize(session.status)}
                      </span>
                    )}
                  </div>
                  <Button
                    disabled={active}
                    aria-label={`${label} ${title}`}
                    onClick={() => openSession(session)}
                  >
                    {label}
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      </details>
    </>
  );
}
