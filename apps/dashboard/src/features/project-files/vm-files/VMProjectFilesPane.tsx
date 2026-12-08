import { Button } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { MutableRefObject, RefObject } from 'react';
import type { CodeEditorHandle } from '../../../shared/code-editor';
import type { VMProjectBinding, vmProjectsAPI } from '../vm-api';
import { VMProjectDirectoryPane } from './VMProjectDirectoryPane';
import { VMProjectEditorPane } from './VMProjectEditorPane';
import { VMProjectRecoveryBanners } from './VMProjectRecoveryBanners';
import { needsVMProjectReconnect } from './useVMProjectFileSync';
import type { useVMProjectFileSync } from './useVMProjectFileSync';
import type {
  VMProjectFeedback,
  VMProjectFileError,
} from './useVMProjectFileActions';
import type { VMFileDraft, VMFileEditorState } from './vm-file-draft';
import { vmFileTargetKey } from './vm-file-observer';

export interface VMProjectFilesPaneProps {
  desktop: DesktopAPI;
  windowId: string;
  id: string;
  binding: VMProjectBinding | null;
  section: string;
  folder: string;
  file: string;
  cursor: string;
  isReading: boolean;
  interactive: boolean;
  unavailable: boolean;
  saving: boolean;
  reading: boolean;
  composing: boolean;
  dirty: boolean;
  editing: boolean;
  editor: VMFileEditorState | null;
  pendingRecovery: VMFileDraft | null;
  blockedRecovery: boolean;
  fileErrors: string[];
  error: VMProjectFileError | null;
  connectionDataPresent: boolean;
  connectionError: string | undefined;
  listingData:
    Awaited<ReturnType<typeof vmProjectsAPI.files>> | null | undefined;
  listingError: string | undefined;
  existingReconnect: boolean;
  feedback: VMProjectFeedback | null;
  visibleNotice: ReturnType<typeof useVMProjectFileSync>['visibleNotice'];
  observedTarget: string;
  filesActive: MutableRefObject<boolean>;
  navigationGeneration: MutableRefObject<number>;
  inputGeneration: MutableRefObject<number>;
  returnToDirectory: MutableRefObject<boolean>;
  latest: MutableRefObject<{
    editor: VMFileEditorState | null;
    manualFile: string | null;
    binding: VMProjectBinding | null;
    dirty: boolean;
    blockedRecovery: boolean;
  }>;
  directory: RefObject<HTMLElement | null>;
  preview: RefObject<HTMLElement | null>;
  editorInput: RefObject<CodeEditorHandle | null>;
  inputPending: () => boolean;
  focusContent: () => void;
  persist: (
    next: VMFileEditorState | null,
    nextBinding?: VMProjectBinding | null,
  ) => boolean;
  downloadFileDraft: (
    binding: VMProjectBinding,
    path: string,
    generation: number,
  ) => void;
  navigate: (path: string, nextFile?: string) => Promise<void>;
  save: () => Promise<void>;
  finishEditing: () => Promise<void>;
  reloadFile: (
    binding: VMProjectBinding,
    path: string,
    generation: number,
  ) => Promise<void>;
  reconnectProject: () => Promise<void>;
  checkFile: () => void;
  setReadRequest: (updater: (value: number) => number) => void;
  setRefresh: (updater: (value: number) => number) => void;
  setBlockedRecovery: (blocked: boolean) => void;
  setOriginalBinding: (binding: VMProjectBinding | null) => void;
  setEditor: (editor: VMFileEditorState | null) => void;
  setManualFile: (path: string | null) => void;
  setPendingRecovery: (recovery: VMFileDraft | null) => void;
  setFeedback: (feedback: VMProjectFeedback | null) => void;
  onCompositionChange: (active: boolean) => void;
}

export function VMProjectFilesPane({
  desktop,
  windowId,
  id,
  binding,
  section,
  folder,
  file,
  cursor,
  isReading,
  interactive,
  unavailable,
  saving,
  reading,
  composing,
  dirty,
  editing,
  editor,
  pendingRecovery,
  blockedRecovery,
  fileErrors,
  error,
  connectionDataPresent,
  connectionError,
  listingData,
  listingError,
  existingReconnect,
  feedback,
  visibleNotice,
  observedTarget,
  filesActive,
  navigationGeneration,
  inputGeneration,
  returnToDirectory,
  latest,
  directory,
  preview,
  editorInput,
  inputPending,
  focusContent,
  persist,
  downloadFileDraft,
  navigate,
  save,
  finishEditing,
  reloadFile,
  reconnectProject,
  checkFile,
  setReadRequest,
  setRefresh,
  setBlockedRecovery,
  setOriginalBinding,
  setEditor,
  setManualFile,
  setPendingRecovery,
  setFeedback,
  onCompositionChange,
}: VMProjectFilesPaneProps) {
  const downloadAction = editor &&
    dirty &&
    !pendingRecovery &&
    !blockedRecovery &&
    binding && (
      <Button
        disabled={composing || !interactive}
        onClick={() =>
          downloadFileDraft(binding, editor.path, navigationGeneration.current)
        }
      >
        Download Draft
      </Button>
    );

  return (
    <section
      className="vm-project-pane vm-project-files-pane"
      aria-label="Project files"
      hidden={section !== 'files'}
      inert={!interactive}
    >
      <VMProjectRecoveryBanners
        interactive={interactive}
        saving={saving}
        reading={reading}
        composing={composing}
        hasEditor={!!editor}
        fileErrors={fileErrors}
        errorOperation={error?.operation}
        errorNeedsReconnect={needsVMProjectReconnect(error)}
        hasConnectionError={!!connectionError}
        hasListingError={!!listingError}
        existingReconnect={existingReconnect}
        connecting={!connectionDataPresent && !connectionError}
        actionFeedback={
          feedback?.kind === 'action' ? feedback.message : undefined
        }
        blockedRecovery={blockedRecovery}
        pendingRecoveryPath={pendingRecovery?.editor.path}
        visibleNotice={visibleNotice}
        downloadAction={downloadAction}
        onRetryRead={() => {
          focusContent();
          setReadRequest((value) => value + 1);
        }}
        onReloadFile={() => {
          if (!editor || !binding) return;
          focusContent();
          void reloadFile(binding, editor.path, navigationGeneration.current);
        }}
        onRefreshListing={() => {
          focusContent();
          setRefresh((value) => value + 1);
        }}
        onReconnect={() => {
          focusContent();
          void reconnectProject();
        }}
        onDiscardBlockedRecovery={() =>
          void (async () => {
            const answer = await desktop.dialog({
              title: 'Discard stored recovery?',
              message:
                'This removes the unreadable VM project recovery record from this tab. Its contents cannot be recovered by AXV afterward.',
              buttons: [
                { label: 'Cancel', value: 'cancel', cancel: true },
                { label: 'Discard', value: 'discard', default: true },
              ],
            });
            if (answer?.button === 'discard' && persist(null))
              setBlockedRecovery(false);
          })()
        }
        onRestoreDraft={() => {
          if (!pendingRecovery) return;
          navigationGeneration.current++;
          setOriginalBinding(pendingRecovery.binding);
          setEditor(pendingRecovery.editor);
          setManualFile(pendingRecovery.editor.path);
          desktop.updateWindowState(windowId, {
            file: pendingRecovery.editor.path,
            folder: pendingRecovery.editor.path
              .split('/')
              .slice(0, -1)
              .join('/'),
            reading: true,
          });
          setPendingRecovery(null);
        }}
        onDiscardDraft={() => {
          if (persist(null)) setPendingRecovery(null);
        }}
        onRetryCheck={checkFile}
      />
      <div className={`project-content${isReading ? ' is-reading' : ''}`}>
        <VMProjectDirectoryPane
          directoryRef={directory}
          binding={binding}
          pendingRecovery={!!pendingRecovery}
          listingData={listingData}
          listingError={listingError}
          folder={folder}
          file={file}
          cursor={cursor}
          interactive={interactive}
          saving={saving}
          composing={composing}
          onNavigate={(path, nextFile) => void navigate(path, nextFile)}
          onCursorChange={(nextCursor) =>
            desktop.updateWindowState(windowId, { cursor: nextCursor })
          }
        />
        <VMProjectEditorPane
          previewRef={preview}
          editorRef={editorInput}
          file={file}
          editor={editor}
          pendingRecovery={!!pendingRecovery}
          blockedRecovery={blockedRecovery}
          observedTarget={observedTarget}
          dirty={dirty}
          editing={editing}
          saving={saving}
          reading={reading}
          composing={composing}
          unavailable={unavailable}
          interactive={interactive}
          readFailed={error?.operation === 'read'}
          onBack={(event) => {
            if (!filesActive.current || inputPending()) return;
            event.currentTarget.focus({ preventScroll: true });
            navigationGeneration.current++;
            returnToDirectory.current = true;
            desktop.updateWindowState(windowId, {
              reading: false,
            });
          }}
          onReload={() => {
            if (editor && binding)
              void reloadFile(
                binding,
                editor.path,
                navigationGeneration.current,
              );
          }}
          onSave={() => void save()}
          onFinishEditing={() => void finishEditing()}
          onStartEditing={() => {
            if (!filesActive.current || !editor) return;
            setManualFile(editor.path);
            latest.current = {
              ...latest.current,
              manualFile: editor.path,
            };
            editorInput.current?.focus();
          }}
          onCompositionChange={onCompositionChange}
          onEditorChange={(text, change) => {
            const current = latest.current;
            if (
              (!filesActive.current && change.source !== 'composition') ||
              current.blockedRecovery ||
              !current.editor ||
              !current.binding ||
              current.manualFile !== current.editor.path ||
              change.documentId !==
                vmFileTargetKey(id, current.binding, current.editor.path)
            )
              return;
            inputGeneration.current++;
            const next = { ...current.editor, text };
            setEditor(next);
            latest.current = {
              ...latest.current,
              editor: next,
              dirty: next.text !== next.saved,
            };
            persist(next);
            setFeedback(null);
          }}
        />
      </div>
    </section>
  );
}
