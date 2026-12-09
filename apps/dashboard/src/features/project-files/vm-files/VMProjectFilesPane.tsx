import type { MouseEvent, MutableRefObject, ReactNode, RefObject } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type {
  CodeEditorChange,
  CodeEditorHandle,
} from '../../../shared/code-editor';
import type { ProjectFile } from '../../../shared/domains/projects/api';
import type {
  VMProject,
  VMProjectBinding,
} from '../../../shared/domains/projects/vm-api';
import { VMProjectDirectoryPane } from './VMProjectDirectoryPane';
import { VMProjectEditorPane } from './VMProjectEditorPane';
import { VMProjectRecoveryBanners } from './VMProjectRecoveryBanners';
import type { VMProjectRecoveryBannersProps } from './VMProjectRecoveryBanners';
import type { VMFileDraft, VMFileEditorState } from './vm-file-draft';
import { vmFileTargetKey } from './vm-file-observer';
import type {
  VMProjectFeedback,
  VMProjectFileError,
} from './useVMProjectFileActions';
import { needsVMProjectReconnect } from './useVMProjectFileSync';

export function VMProjectFilesPane({
  desktop,
  windowId,
  projectId,
  section,
  interactive,
  binding,
  editor,
  saving,
  reading,
  composing,
  dirty,
  editing,
  unavailable,
  isReading,
  folder,
  file,
  cursor,
  fileErrors,
  error,
  connectionDataPresent,
  connectionError,
  listingData,
  listingError,
  existingReconnect,
  feedback,
  blockedRecovery,
  pendingRecovery,
  visibleNotice,
  observedTarget,
  downloadAction,
  directory,
  preview,
  editorInput,
  latest,
  filesActive,
  navigationGeneration,
  inputGeneration,
  returnToDirectory,
  inputPending,
  persist,
  focusContent,
  setPendingRecovery,
  setBlockedRecovery,
  setOriginalBinding,
  setEditor,
  setManualFile,
  setReadRequest,
  setRefresh,
  setFeedback,
  navigate,
  save,
  finishEditing,
  reloadFile,
  reconnectProject,
  checkFile,
  compositionChanged,
}: {
  desktop: DesktopAPI;
  windowId: string;
  projectId: string;
  section: string;
  interactive: boolean;
  binding: VMProjectBinding | null;
  editor: VMFileEditorState | null;
  saving: boolean;
  reading: boolean;
  composing: boolean;
  dirty: boolean;
  editing: boolean;
  unavailable: boolean;
  isReading: boolean;
  folder: string;
  file: string;
  cursor: string;
  fileErrors: (string | undefined)[];
  error: VMProjectFileError | null;
  connectionDataPresent: boolean;
  connectionError?: string;
  listingData?: {
    project: VMProject;
    binding: VMProjectBinding;
    entries: ProjectFile[];
    nextCursor?: string;
    truncated?: boolean;
  } | null;
  listingError?: string;
  existingReconnect: boolean;
  feedback: VMProjectFeedback | null;
  blockedRecovery: boolean;
  pendingRecovery: VMFileDraft | null;
  visibleNotice: VMProjectRecoveryBannersProps['visibleNotice'];
  observedTarget: string;
  downloadAction: ReactNode;
  directory: RefObject<HTMLElement | null>;
  preview: RefObject<HTMLElement | null>;
  editorInput: RefObject<CodeEditorHandle | null>;
  latest: MutableRefObject<{
    editor: VMFileEditorState | null;
    manualFile: string | null;
    binding: VMProjectBinding | null;
    saving: boolean;
    dirty: boolean;
    pendingRecovery: VMFileDraft | null;
    blockedRecovery: boolean;
    error: VMProjectFileError | null;
    draftError: string;
  }>;
  filesActive: MutableRefObject<boolean>;
  navigationGeneration: MutableRefObject<number>;
  inputGeneration: MutableRefObject<number>;
  returnToDirectory: MutableRefObject<boolean>;
  inputPending: () => boolean;
  persist: (
    next: VMFileEditorState | null,
    nextBinding?: VMProjectBinding | null,
  ) => boolean;
  focusContent: () => void;
  setPendingRecovery: (next: VMFileDraft | null) => void;
  setBlockedRecovery: (blocked: boolean) => void;
  setOriginalBinding: (next: VMProjectBinding | null) => void;
  setEditor: (next: VMFileEditorState | null) => void;
  setManualFile: (next: string | null) => void;
  setReadRequest: (updater: (value: number) => number) => void;
  setRefresh: (updater: (value: number) => number) => void;
  setFeedback: (next: VMProjectFeedback | null) => void;
  navigate: (path: string, nextFile?: string) => Promise<void>;
  save: () => Promise<void>;
  finishEditing: () => Promise<void>;
  reloadFile: (
    targetBinding: VMProjectBinding | null,
    targetPath: string,
    generation: number,
  ) => Promise<void>;
  reconnectProject: () => Promise<void>;
  checkFile: () => void;
  compositionChanged: (active: boolean) => void;
}) {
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
          if (!editor) return;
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
          onBack={(event: MouseEvent<HTMLButtonElement>) => {
            if (!filesActive.current || inputPending()) return;
            event.currentTarget.focus({ preventScroll: true });
            navigationGeneration.current++;
            returnToDirectory.current = true;
            desktop.updateWindowState(windowId, {
              reading: false,
            });
          }}
          onReload={() => {
            if (editor)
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
          onCompositionChange={compositionChanged}
          onEditorChange={(text: string, change: CodeEditorChange) => {
            const current = latest.current;
            if (
              (!filesActive.current && change.source !== 'composition') ||
              current.blockedRecovery ||
              !current.editor ||
              !current.binding ||
              current.manualFile !== current.editor.path ||
              change.documentId !==
                vmFileTargetKey(projectId, current.binding, current.editor.path)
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
