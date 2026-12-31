import type { ReactNode, RefObject } from 'react';
import { Button, IconButton, StatusBar } from '@cofy-x/axv-nextstep';
import type { DesktopAPI, MenuItem } from '@cofy-x/axv-nextstep';
import type { Terminal } from '@xterm/xterm';
import { MobileTerminalKeybar } from './MobileTerminalKeybar';
import { TerminalMessageBanner } from './TerminalMessageBanner';
import { DEFAULT_TERMINAL_FONT_SIZE } from './terminal-font';
import type { TerminalSize } from './terminal-size';
import type { TerminalState } from './terminal-state';

export interface ShellTerminalViewProps {
  windowId: string;
  desktop: DesktopAPI;
  interactive: boolean;
  projectPath?: string;
  screenRef: RefObject<HTMLDivElement | null>;
  terminalRef: RefObject<Terminal | null>;
  state: TerminalState;
  size: TerminalSize;
  fontSize: number;
  hasSelection: boolean;
  feedback: string;
  ctrlActive: boolean;
  live: boolean;
  toolbarLeading: ReactNode;
  caption: ReactNode;
  captionTitle?: string;
  minimalChrome?: boolean;
  statusContext?: string;
  statusContextTitle?: string;
  restartLabel: string;
  moreLabel: string;
  statusLabel: string;
  onDismissFeedback: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onInterrupt: () => void;
  onRestart: () => void;
  onToggleCtrl: () => void;
  onSendKeybar: (sequence: string) => void;
  buildMoreMenu: () => MenuItem[];
  buildContextMenu: () => MenuItem[];
}

export function ShellTerminalView({
  windowId,
  desktop,
  interactive,
  projectPath,
  screenRef,
  terminalRef,
  state,
  size,
  fontSize,
  hasSelection,
  feedback,
  ctrlActive,
  live,
  toolbarLeading,
  caption,
  captionTitle,
  minimalChrome = false,
  statusContext,
  statusContextTitle,
  restartLabel,
  moreLabel,
  statusLabel,
  onDismissFeedback,
  onCopy,
  onPaste,
  onInterrupt,
  onRestart,
  onToggleCtrl,
  onSendKeybar,
  buildMoreMenu,
  buildContextMenu,
}: ShellTerminalViewProps) {
  const openMoreMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus({ preventScroll: true });
    const rect = event.currentTarget.getBoundingClientRect();
    desktop.contextMenu(
      buildMoreMenu(),
      { x: rect.left, y: rect.bottom },
      { title: 'Session', ownerWindowId: windowId },
    );
  };

  return (
    <div
      className="terminal-app"
      data-state={state.phase}
      data-session-id={windowId}
      data-project-path={projectPath}
    >
      {!minimalChrome && (
        <div className="app-toolbar terminal-toolbar shell-toolbar">
          {toolbarLeading}
          <span className="toolbar-caption" title={captionTitle}>
            {caption}
          </span>
          {!live && <Button onClick={onRestart}>{restartLabel}</Button>}
          <IconButton
            icon="copy"
            label="Copy"
            disabled={!hasSelection}
            onClick={onCopy}
          />
          {live && (
            <>
              <IconButton
                icon="paste"
                label="Paste"
                disabled={state.phase !== 'connected'}
                onClick={onPaste}
              />
              <Button
                disabled={state.phase !== 'connected'}
                onClick={onInterrupt}
              >
                Interrupt
              </Button>
            </>
          )}
          <IconButton
            icon="more"
            label={moreLabel}
            aria-haspopup="menu"
            onClick={openMoreMenu}
          />
        </div>
      )}
      <TerminalMessageBanner
        phase={state.phase}
        stateMessage={state.message}
        feedback={feedback}
        onDismissFeedback={onDismissFeedback}
      />
      <div
        className="terminal-screen"
        data-testid="terminal-screen"
        onMouseDown={(event) => {
          if (
            event.button === 2 &&
            terminalRef.current?.modes.mouseTrackingMode === 'none'
          ) {
            event.preventDefault();
          }
        }}
        onContextMenu={(event) => {
          const term = terminalRef.current;
          if (
            term &&
            term.modes.mouseTrackingMode !== 'none' &&
            !event.shiftKey
          ) {
            return;
          }
          event.preventDefault();
          if (
            interactive &&
            state.phase === 'connected' &&
            !desktop.isOverlayOpen?.()
          ) {
            term?.focus();
          }
          desktop.contextMenu(
            buildContextMenu(),
            { x: event.clientX, y: event.clientY },
            { title: 'Terminal', ownerWindowId: windowId },
          );
        }}
      >
        <div className="terminal-emulator" ref={screenRef} />
      </div>
      {live && (
        <MobileTerminalKeybar
          disabled={state.phase !== 'connected'}
          ctrlActive={ctrlActive}
          onToggleCtrl={onToggleCtrl}
          onSend={onSendKeybar}
        />
      )}
      <StatusBar
        className={minimalChrome ? 'terminal-status-bar--minimal' : undefined}
      >
        {minimalChrome ? (
          <div className="terminal-status-left">
            <span data-testid="terminal-status" data-state={state.phase}>
              {statusLabel}
            </span>
            {statusContext && (
              <span
                className="terminal-status-context"
                title={statusContextTitle}
              >
                {statusContext}
              </span>
            )}
          </div>
        ) : (
          <span data-testid="terminal-status" data-state={state.phase}>
            {statusLabel}
          </span>
        )}
        <div className="terminal-status-right">
          {minimalChrome && !live && (
            <Button className="terminal-status-restart" onClick={onRestart}>
              {restartLabel}
            </Button>
          )}
          {fontSize !== DEFAULT_TERMINAL_FONT_SIZE && (
            <span className="terminal-font-badge" title="Terminal font size">
              {fontSize}px
            </span>
          )}
          <span className="terminal-dimensions">
            {size.cols} × {size.rows}
          </span>
          {minimalChrome && (
            <div className="terminal-status-actions">
              <IconButton
                icon="copy"
                label="Copy"
                className="terminal-status-icon-btn"
                disabled={!hasSelection}
                onClick={onCopy}
              />
              {live && (
                <IconButton
                  icon="paste"
                  label="Paste"
                  className="terminal-status-icon-btn"
                  disabled={state.phase !== 'connected'}
                  onClick={onPaste}
                />
              )}
              <IconButton
                icon="more"
                label={moreLabel}
                className="terminal-status-icon-btn"
                aria-haspopup="menu"
                onClick={openMoreMenu}
              />
            </div>
          )}
        </div>
      </StatusBar>
    </div>
  );
}
