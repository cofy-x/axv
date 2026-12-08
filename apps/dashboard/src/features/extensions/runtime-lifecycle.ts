import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { extensionErrorMessage } from './runtime-drafts';

export interface ManageableExtensionRuntime {
  readonly appId: string;
  readonly windowId: string;
  hasUnsaved(): boolean;
  discard(): void;
  save(): Promise<void>;
  reportError(error: unknown): void;
  dispose(): void;
}

const runtimes = new Map<string, ManageableExtensionRuntime>();

export function registerExtensionRuntime(
  runtime: ManageableExtensionRuntime,
): () => void {
  runtimes.set(runtime.windowId, runtime);
  return () => {
    if (runtimes.get(runtime.windowId) === runtime)
      runtimes.delete(runtime.windowId);
    runtime.dispose();
  };
}

async function prepareRuntime(
  desktop: DesktopAPI,
  runtime: ManageableExtensionRuntime,
) {
  if (!runtime.hasUnsaved()) return true;
  const result = await desktop.dialog({
    title: 'Unsaved application data',
    message: 'Save the application draft before continuing, or discard it.',
    buttons: [
      { label: 'Cancel', value: 'cancel', cancel: true },
      { label: 'Discard', value: 'discard' },
      { label: 'Save', value: 'save', default: true },
    ],
  });
  if (result?.button === 'discard') {
    try {
      runtime.discard();
      return true;
    } catch (error) {
      runtime.reportError(error);
      await desktop.dialog({
        title: 'Draft retained',
        message: extensionErrorMessage(error),
        buttons: [{ label: 'OK', value: 'ok', default: true }],
      });
      return false;
    }
  }
  if (result?.button !== 'save') return false;
  try {
    await runtime.save();
    if (runtime.hasUnsaved()) {
      runtime.reportError(
        'Newer edits remain unsaved. Save them before continuing.',
      );
      await desktop.dialog({
        title: 'Draft retained',
        message: 'Newer edits remain unsaved. Save them before continuing.',
        buttons: [{ label: 'OK', value: 'ok', default: true }],
      });
      return false;
    }
    return true;
  } catch (error) {
    runtime.reportError(error);
    await desktop.dialog({
      title: 'Application not saved',
      message: extensionErrorMessage(error),
      buttons: [{ label: 'OK', value: 'ok', default: true }],
    });
    return false;
  }
}

export async function prepareExtensionChange(
  desktop: DesktopAPI,
  appId: string,
) {
  for (const runtime of runtimes.values())
    if (runtime.appId === appId && !(await prepareRuntime(desktop, runtime)))
      return false;
  return true;
}

export const prepareExtensionClose = prepareRuntime;
