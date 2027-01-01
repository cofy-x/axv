import type { MutableRefObject } from 'react';
import { Button, IconButton } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';

interface VMTaskToolbarProps {
  desktop: DesktopAPI;
  windowId: string;
  mounted: MutableRefObject<boolean>;
  interactive: boolean;
  composing: boolean;
  selectedId: string;
  browsing: boolean;
  busy: boolean;
  hasPending: boolean;
  hasRecoveryError: boolean;
  onBrowse: () => void;
  onToggleCompose: () => void;
  onRefresh: () => void;
  onOpenFiles: () => void;
  onReconnect: () => void;
}

export function VMTaskToolbar({
  desktop,
  windowId,
  mounted,
  interactive,
  composing,
  selectedId,
  browsing,
  busy,
  hasPending,
  hasRecoveryError,
  onBrowse,
  onToggleCompose,
  onRefresh,
  onOpenFiles,
  onReconnect,
}: VMTaskToolbarProps) {
  return (
    <div className="app-toolbar">
      {(composing || (selectedId && !browsing)) && (
        <IconButton
          className="vm-task-back"
          icon="back"
          label="Back to Tasks"
          disabled={!interactive}
          onClick={onBrowse}
        />
      )}
      <Button
        primary={composing}
        aria-expanded={composing}
        disabled={!interactive}
        onClick={onToggleCompose}
      >
        New Task
      </Button>
      <IconButton
        icon="refresh"
        label="Refresh"
        disabled={!interactive}
        onClick={onRefresh}
      />
      <IconButton
        icon="more"
        label="More task actions"
        aria-haspopup="menu"
        className="vm-task-more"
        onClick={(event) => {
          if (!interactive) return;
          event.currentTarget.focus({ preventScroll: true });
          const rect = event.currentTarget.getBoundingClientRect();
          desktop.contextMenu(
            [
              { label: 'Project Files', action: onOpenFiles },
              {
                label: 'Reconnect VM',
                disabled: busy || hasPending || hasRecoveryError,
                action: onReconnect,
              },
              { separator: true },
              {
                label: 'Task Help',
                action: () => {
                  if (mounted.current)
                    void desktop.dialog({
                      title: 'Task Help',
                      message: (
                        <>
                          <p>
                            Commands use /bin/sh -lc inside the selected VM and
                            project directory. Save file edits before running.
                          </p>
                          <p>
                            Accepted tasks continue after this window or browser
                            closes. Cancel stops only the displayed attempt in
                            its original VM. Retry creates a new attempt after a
                            final outcome.
                          </p>
                          <p>
                            Execution options control timeout, CPU, memory,
                            processes and log capacity. Unsupported enforcement
                            rejects a task; reaching the log limit stops it.
                            Per-task disk, I/O and network controls are
                            unavailable.
                          </p>
                        </>
                      ),
                      buttons: [
                        {
                          label: 'Close',
                          value: 'close',
                          cancel: true,
                          default: true,
                        },
                      ],
                    });
                },
              },
            ],
            { x: rect.left, y: rect.bottom },
            { title: 'Task actions', ownerWindowId: windowId },
          );
        }}
      />
    </div>
  );
}
