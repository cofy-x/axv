import type { MouseEvent, ReactNode, RefObject } from 'react';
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
import type {
  VMProjectFeedback,
  VMProjectFileError,
} from './useVMProjectFileActions';
import { needsVMProjectReconnect } from './useVMProjectFileSync';

export interface VMProjectFilesViewModel {
  windowId: string;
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

export interface VMProjectFilesDomRefs {
  directory: RefObject<HTMLElement | null>;
  preview: RefObject<HTMLElement | null>;
  editorInput: RefObject<CodeEditorHandle | null>;
}

export interface VMProjectFilesPaneActions {
  focusContent: () => void;
  navigate: (path: string, nextFile?: string) => Promise<void>;
  save: () => Promise<void>;
  finishEditing: () => Promise<void>;
  reloadCurrentFile: () => void;
  reconnectProject: () => Promise<void>;
  retryRead: () => void;
  refreshListing: () => void;
  restoreDraft: () => void;
  discardDraft: () => void;
  discardBlockedRecovery: () => void;
  startEditing: () => void;
  backToDirectory: (trigger?: HTMLButtonElement | null) => void;
  onEditorChange: (text: string, change: CodeEditorChange) => void;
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
  refs: VMProjectFilesDomRefs;
  actions: VMProjectFilesPaneActions;
}) {
  const {
    windowId,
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
          actions.retryRead();
        }}
        onReloadFile={() => {
          actions.focusContent();
          actions.reloadCurrentFile();
        }}
        onRefreshListing={() => {
          actions.focusContent();
          actions.refreshListing();
        }}
        onReconnect={() => {
          actions.focusContent();
          void actions.reconnectProject();
        }}
        onDiscardBlockedRecovery={actions.discardBlockedRecovery}
        onRestoreDraft={actions.restoreDraft}
        onDiscardDraft={actions.discardDraft}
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
          onBack={(event: MouseEvent<HTMLButtonElement>) =>
            actions.backToDirectory(event.currentTarget)
          }
          onReload={actions.reloadCurrentFile}
          onSave={() => void actions.save()}
          onFinishEditing={() => void actions.finishEditing()}
          onStartEditing={actions.startEditing}
          onCompositionChange={actions.compositionChanged}
          onEditorChange={actions.onEditorChange}
        />
      </div>
    </section>
  );
}
