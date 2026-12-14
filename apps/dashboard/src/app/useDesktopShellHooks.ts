import { useEffect, useState } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { clientIdentityKey } from './client-identity';
import type { QuickSwitcherFilter } from '../features/quick-switcher/items';

export function useClientIdentityGuard(clientId: string) {
  const [identityError, setIdentityError] = useState('');
  useEffect(() => {
    const check = () => {
      try {
        if (localStorage.getItem(clientIdentityKey) === clientId) return;
      } catch {
        // The current page retains its captured identity and in-memory work.
      }
      setIdentityError(
        'Browser storage changed or is unavailable. This page keeps your current work. Save or download drafts before closing.',
      );
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === clientIdentityKey || event.key === null) check();
    };
    globalThis.addEventListener('storage', onStorage);
    globalThis.addEventListener('focus', check);
    check();
    return () => {
      globalThis.removeEventListener('storage', onStorage);
      globalThis.removeEventListener('focus', check);
    };
  }, [clientId]);
  return identityError;
}

export function useQuickSwitcherShortcut(getDesktop: () => DesktopAPI | null) {
  const [quickSwitcher, setQuickSwitcher] = useState<{
    open: boolean;
    filter: QuickSwitcherFilter;
  }>({ open: false, filter: 'all' });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey) return;
      if (event.key.toLowerCase() !== 'k') return;
      if (!event.metaKey && !event.ctrlKey) return;
      if (getDesktop()?.isOverlayOpen?.('dialog')) return;
      const target = event.target instanceof Element ? event.target : null;
      const inTerminal = !!target?.closest('.terminal-emulator, .xterm');
      if (inTerminal && event.ctrlKey && !event.shiftKey && !event.metaKey)
        return;
      event.preventDefault();
      event.stopPropagation();
      setQuickSwitcher((current) =>
        current.open
          ? { open: false, filter: 'all' }
          : { open: true, filter: 'all' },
      );
    };
    globalThis.addEventListener('keydown', onKeyDown, true);
    return () => globalThis.removeEventListener('keydown', onKeyDown, true);
  }, [getDesktop]);

  return [quickSwitcher, setQuickSwitcher] as const;
}
