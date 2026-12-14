import { useEffect, useRef } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';

export interface ConfirmDialogOptions {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  defaultButton?: 'confirm' | 'cancel';
}

export async function confirmDialog(
  desktop: DesktopAPI,
  options: ConfirmDialogOptions,
): Promise<boolean> {
  const defaultButton = options.defaultButton ?? 'confirm';
  const answer = await desktop.dialog({
    title: options.title,
    message: options.message,
    buttons: [
      {
        label: options.cancelLabel ?? 'Cancel',
        value: 'cancel',
        cancel: true,
        ...(defaultButton === 'cancel' ? { default: true } : {}),
      },
      {
        label: options.confirmLabel,
        value: 'confirm',
        ...(defaultButton === 'confirm' ? { default: true } : {}),
      },
    ],
  });
  return answer?.button === 'confirm';
}

export function useDirtyCloseGuard(
  desktop: DesktopAPI,
  windowId: string,
  dirty: boolean,
  options: ConfirmDialogOptions,
) {
  const latest = useRef({ dirty, options });
  latest.current = { dirty, options };
  useEffect(
    () =>
      desktop.beforeClose(windowId, async () => {
        if (!latest.current.dirty) return true;
        return confirmDialog(desktop, latest.current.options);
      }),
    [desktop, windowId],
  );
}

export async function reportError(desktop: DesktopAPI, error: unknown) {
  await desktop.dialog({
    title: 'Action failed',
    message: error instanceof Error ? error.message : String(error),
    buttons: [{ label: 'OK', value: 'ok', default: true }],
  });
}

export async function runCommand(
  desktop: DesktopAPI,
  work: () => Promise<void>,
) {
  try {
    await work();
  } catch (error) {
    await reportError(desktop, error);
  }
}

export async function nameDialog(
  desktop: DesktopAPI,
  title: string,
  value: string,
) {
  const answer = await desktop.dialog({
    title,
    input: { label: 'Name', value },
    buttons: [
      { label: 'Cancel', value: 'cancel', cancel: true },
      { label: 'OK', value: 'ok', default: true },
    ],
  });
  return answer?.button === 'ok' ? answer.value.trim() : null;
}
