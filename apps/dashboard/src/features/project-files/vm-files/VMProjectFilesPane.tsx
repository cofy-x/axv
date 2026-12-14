import type { MouseEvent, MutableRefObject, ReactNode, RefObject } from 'react';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type {
  CodeEditorChange,
  CodeEditorHandle,
} from '../../../shared/code-editor';
import { confirmDialog } from '../../../shared/desktop/dialogs';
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

export interface VMProjectFilesViewModel {
  windowId: string;
  projectId: string;
  section: string;
  interactive: boolean;
  isReading: boolean;
  folder: string;
  file: string;
  cursor: string;
  binding: VMProjectBinding | null;
}

export interface VMProjectFilesEditorModel {
  editor: VMFileEditorState | null;
  saving: boolean;
  reading: boolean;
  composing: boolean;
  dirty: boolean;
  editing: boolean;
  unavailable: boolean;
  observedTarget: string;
}

export interface VMProjectFilesStatusModel {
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
  downloadAction: ReactNode;
}

export interface VMProjectFilesRefs {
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
}

export interface VMProjectFilesActions {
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
}

export function VMProjectFilesPane({
  desktop,
  view,
  editorState,
  status,
  refs,
  actions,
}: {
  desktop: DesktopAPI;
  view: VMProjectFilesViewModel;
  editorState: VMProjectFilesEditorModel;
  status: VMProjectFilesStatusModel;
  refs: VMProjectFilesRefs;
  actions: VMProjectFilesActions;
}) {
  const {
    windowId,
    projectId,
    section,
    interactive,
    isReading,
    folder,
    file,
    cursor,
    binding,
  } = view;
  const {
    editor,
    saving,
    reading,
    composing,
    dirty,
    editing,
    unavailable,
    observedTarget,
  } = editorState;
  const {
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
    downloadAction,
  } = status;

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
          actions.focusContent();
          actions.setReadRequest((value) => value + 1);
        }}
        onReloadFile={() => {
          if (!editor) return;
          actions.focusContent();
          void actions.reloadFile(
            binding,
            editor.path,
            refs.navigationGeneration.current,
          );
        }}
        onRefreshListing={() => {
          actions.focusContent();
          actions.setRefresh((value) => value + 1);
        }}
        onReconnect={() => {
          actions.focusContent();
          void actions.reconnectProject();
        }}
        onDiscardBlockedRecovery={() =>
          void (async () => {
            const confirmed = await confirmDialog(desktop, {
              title: 'Discard stored recovery?',
              message:
                'This removes the unreadable VM project recovery record from this tab. Its contents cannot be recovered by AXV afterward.',
              confirmLabel: 'Discard',
            });
            if (confirmed && actions.persist(null))
              actions.setBlockedRecovery(false);
          })()
        }
        onRestoreDraft={() => {
          if (!pendingRecovery) return;
          refs.navigationGeneration.current++;
          actions.setOriginalBinding(pendingRecovery.binding);
          actions.setEditor(pendingRecovery.editor);
          actions.setManualFile(pendingRecovery.editor.path);
          desktop.updateWindowState(windowId, {
            file: pendingRecovery.editor.path,
            folder: pendingRecovery.editor.path
              .split('/')
              .slice(0, -1)
              .join('/'),
            reading: true,
          });
          actions.setPendingRecovery(null);
        }}
        onDiscardDraft={() => {
          if (actions.persist(null)) actions.setPendingRecovery(null);
        }}
        onRetryCheck={actions.checkFile}
      />
      <div className={`project-content${isReading ? ' is-reading' : ''}`}>
        <VMProjectDirectoryPane
          directoryRef={refs.directory}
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
          onNavigate={(path, nextFile) => void actions.navigate(path, nextFile)}
          onCursorChange={(nextCursor) =>
            desktop.updateWindowState(windowId, { cursor: nextCursor })
          }
        />
        <VMProjectEditorPane
          previewRef={refs.preview}
          editorRef={refs.editorInput}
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
            if (!refs.filesActive.current || actions.inputPending()) return;
            event.currentTarget.focus({ preventScroll: true });
            refs.navigationGeneration.current++;
            refs.returnToDirectory.current = true;
            desktop.updateWindowState(windowId, {
              reading: false,
            });
          }}
          onReload={() => {
            if (editor)
              void actions.reloadFile(
                binding,
                editor.path,
                refs.navigationGeneration.current,
              );
          }}
          onSave={() => void actions.save()}
          onFinishEditing={() => void actions.finishEditing()}
          onStartEditing={() => {
            if (!refs.filesActive.current || !editor) return;
            actions.setManualFile(editor.path);
            refs.latest.current = {
              ...refs.latest.current,
              manualFile: editor.path,
            };
            refs.editorInput.current?.focus();
          }}
          onCompositionChange={actions.compositionChanged}
          onEditorChange={(text: string, change: CodeEditorChange) => {
            const current = refs.latest.current;
            if (
              (!refs.filesActive.current && change.source !== 'composition') ||
              current.blockedRecovery ||
              !current.editor ||
              !current.binding ||
              current.manualFile !== current.editor.path ||
              change.documentId !==
                vmFileTargetKey(projectId, current.binding, current.editor.path)
            )
              return;
            refs.inputGeneration.current++;
            const next = { ...current.editor, text };
            actions.setEditor(next);
            refs.latest.current = {
              ...refs.latest.current,
              editor: next,
              dirty: next.text !== next.saved,
            };
            actions.persist(next);
            actions.setFeedback(null);
          }}
        />
      </div>
    </section>
  );
}
