import { useEffect, useLayoutEffect } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import type { CodexSessionRecord } from '../../../shared/domains/codex/api';

export function useCodexManagerFocus({
  managerElement,
  actionFocus,
  actionFocusRow,
  browseFocus,
  returnFolderFocus,
  launchIntent,
  browsing,
  choosingFolder,
  sessions,
  filter,
  baseFilter,
  activeWindowId,
  interactive,
  visible,
  windowId,
  mayFocus,
}: {
  managerElement: RefObject<HTMLDivElement | null>;
  actionFocus: MutableRefObject<HTMLElement | null>;
  actionFocusRow: MutableRefObject<number>;
  browseFocus: MutableRefObject<HTMLElement | null>;
  returnFolderFocus: MutableRefObject<boolean>;
  launchIntent: MutableRefObject<object | null>;
  browsing: boolean;
  choosingFolder: boolean;
  sessions: CodexSessionRecord[];
  filter: 'unarchived' | 'archived' | 'attention';
  baseFilter: 'unarchived' | 'archived';
  activeWindowId: string | null;
  interactive: boolean;
  visible: boolean;
  windowId: string;
  mayFocus: () => boolean;
}) {
  useLayoutEffect(() => {
    if (!choosingFolder && returnFolderFocus.current) {
      returnFolderFocus.current = false;
      if (mayFocus() && document.activeElement === document.body) {
        const manager = managerElement.current;
        (
          manager?.querySelector<HTMLButtonElement>(
            '[aria-controls="codex-folder-picker"]:not(:disabled)',
          ) ||
          manager?.querySelector<HTMLButtonElement>(
            '.codex-manager-tools [aria-label="Refresh"]',
          )
        )?.focus();
      }
    }
    const target = browseFocus.current;
    if (!browsing && target) {
      browseFocus.current = null;
      if (
        choosingFolder &&
        mayFocus() &&
        document.activeElement === document.body
      ) {
        if (target.isConnected && !target.matches(':disabled')) target.focus();
        else
          managerElement.current
            ?.querySelector<HTMLInputElement>('#codex-folder-picker input')
            ?.focus();
      }
    }
  }, [
    browsing,
    choosingFolder,
    mayFocus,
    managerElement,
    browseFocus,
    returnFolderFocus,
  ]);

  useEffect(() => {
    const focus = (event: FocusEvent) => {
      if (
        event.target instanceof HTMLElement &&
        event.target !== document.body &&
        !managerElement.current?.contains(event.target)
      ) {
        actionFocus.current = null;
        browseFocus.current = null;
        launchIntent.current = null;
      }
    };
    const pointer = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !managerElement.current?.contains(event.target)
      ) {
        actionFocus.current = null;
        browseFocus.current = null;
        launchIntent.current = null;
      }
    };
    document.addEventListener('focusin', focus);
    document.addEventListener('pointerdown', pointer, true);
    return () => {
      document.removeEventListener('focusin', focus);
      document.removeEventListener('pointerdown', pointer, true);
    };
  }, [managerElement, actionFocus, browseFocus, launchIntent]);

  useLayoutEffect(() => {
    const focused = actionFocus.current;
    if (
      focused &&
      !focused.isConnected &&
      document.activeElement === document.body &&
      mayFocus()
    ) {
      const manager = managerElement.current;
      const actions = Array.from(
        manager?.querySelectorAll<HTMLButtonElement>(
          '[data-action-needed="true"] [data-session-primary-action]:not(:disabled)',
        ) || [],
      );
      const target =
        actions[Math.min(actionFocusRow.current, actions.length - 1)] ||
        manager?.querySelector<HTMLButtonElement>(
          '[data-testid="codex-action-needed"]',
        ) ||
        manager?.querySelector<HTMLButtonElement>(
          `[data-session-filter="${baseFilter}"]`,
        );
      target?.focus();
    }
  }, [
    sessions,
    filter,
    baseFilter,
    activeWindowId,
    interactive,
    visible,
    windowId,
    mayFocus,
    managerElement,
    actionFocus,
    actionFocusRow,
  ]);
}
