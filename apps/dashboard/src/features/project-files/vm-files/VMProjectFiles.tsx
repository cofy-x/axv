import '../project-files.css';
import { useEffect } from 'react';
import { Button, StatusBar, Tabs } from '@cofy-x/axv-nextstep';
import type { AppWindowProps } from '@cofy-x/axv-nextstep';
import { preloadCodeEditor } from '../../../shared/code-editor';
import { VMProjectToolPanes } from './VMProjectToolPanes';
import { VMProjectLocationDetails } from './VMProjectLocationDetails';
import { VMProjectFilesPane } from './VMProjectFilesPane';
import { VMProjectNoticesBar } from './VMProjectNoticesBar';
import { VMProjectToolbar } from './VMProjectToolbar';
import { openVMProjectMoreMenu } from './vm-project-menu';
import type { RegisterVMFileCloseGuard } from './useVMProjectFileSync';
import { useVMProjectFilesController } from './useVMProjectFilesController';

interface VMProjectFileProps extends AppWindowProps {
  recoveryKey: string;
  registerFileGuard: RegisterVMFileCloseGuard;
}

export function VMProjectFiles({
  window,
  desktop,
  visible: windowVisible,
  interactive: windowInteractive,
  recoveryKey,
  registerFileGuard,
}: VMProjectFileProps) {
  const controller = useVMProjectFilesController({
    window,
    desktop,
    windowVisible,
    windowInteractive,
    recoveryKey,
    registerFileGuard,
  });
  const {
    id,
    hostId,
    section,
    interactive,
    folder,
    file,
    cursor,
    isReading,
    binding,
    project,
    connection,
    listing,
    dirty,
    editing,
    unavailable,
    fileErrors,
    fileNotice,
    previewNotice,
    backupNotice,
    githubNotice,
    pendingRecovery,
    blockedRecovery,
    editor,
    saving,
    reading,
    error,
    feedback,
    composing,
    sync,
    actions,
    launchers,
    refs,
    setters,
    selectSection,
    focusContent,
    inputPending,
    persist,
    compositionChanged,
  } = controller;

  useEffect(() => {
    if (section === 'files' && file) preloadCodeEditor(file);
  }, [section, file]);

  const menuTitle = `${project?.name || 'VM project'} · ${id.slice(0, 8)}`;
  const downloadAction = editor &&
    dirty &&
    !pendingRecovery &&
    !blockedRecovery && (
      <Button
        disabled={composing || !interactive}
        onClick={() =>
          actions.downloadFileDraft(
            binding,
            editor.path,
            refs.navigationGeneration.current,
          )
        }
      >
        Download Draft
      </Button>
    );

  return (
    <div className="project-browser vm-project-browser">
      <VMProjectToolbar
        desktop={desktop}
        projectId={id}
        hostId={hostId}
        project={project}
        binding={binding}
        section={section}
        folder={folder}
        windowInteractive={windowInteractive}
        interactive={interactive}
        unavailable={unavailable}
        saving={saving}
        composing={composing}
        openingTerminal={launchers.openingTerminal}
        openingCodex={launchers.openingCodex}
        onOpenTerminal={() => void launchers.openProjectTerminal()}
        onOpenCodex={() => void launchers.openProjectCodex()}
        onOpenMoreMenu={(rect) =>
          openVMProjectMoreMenu({
            desktop,
            rect,
            menuTitle,
            target: refs.latest.current.binding,
            generation: refs.navigationGeneration.current,
            path: editor?.path || '',
            unavailable,
            saving,
            composing,
            interactive,
            hasPendingRecovery: !!pendingRecovery,
            blockedRecovery,
            isMounted: () => refs.mounted.current,
            ownsLocation: actions.ownsLocation,
            onCreate: (kind) => void actions.create(kind),
            onDownloadDraft: actions.downloadFileDraft,
            onReconnect: (target, generation) =>
              void actions.reconnectProject(target, generation),
          })
        }
        onNavigateUp={() =>
          void actions.navigate(folder.split('/').slice(0, -1).join('/'))
        }
        onRefresh={() => setters.setRefresh((value) => value + 1)}
      />
      <VMProjectLocationDetails
        section={section}
        folder={folder}
        id={id}
        hostId={hostId}
        project={project}
        binding={binding}
      />
      <div className="vm-project-sections">
        <Tabs
          label="VM project view"
          value={section}
          onChange={selectSection}
          tabs={[
            {
              id: 'files',
              label: 'Files',
              disabled: !windowInteractive || composing,
            },
            {
              id: 'previews',
              label: 'Previews',
              disabled: !windowInteractive || composing,
            },
            {
              id: 'backups',
              label: 'Backups',
              disabled: !windowInteractive || composing,
            },
            {
              id: 'github',
              label: 'GitHub',
              disabled: !windowInteractive || composing,
            },
          ]}
        >
          <VMProjectNoticesBar
            section={section}
            windowInteractive={!!windowInteractive}
            fileNotice={fileNotice}
            previewNotice={previewNotice}
            backupNotice={backupNotice}
            githubNotice={githubNotice}
            onSelectSection={selectSection}
          />
          <VMProjectFilesPane
            desktop={desktop}
            view={{
              windowId: window.id,
              projectId: id,
              section,
              interactive,
              isReading,
              folder,
              file,
              cursor,
              binding,
            }}
            editorState={{
              editor,
              saving,
              reading,
              composing,
              dirty,
              editing,
              unavailable,
              observedTarget: sync.observedTarget,
            }}
            status={{
              fileErrors,
              error,
              connectionDataPresent: !!connection.data,
              connectionError: connection.error,
              listingData: listing.data,
              listingError: listing.error,
              existingReconnect: sync.existingReconnect,
              feedback,
              blockedRecovery,
              pendingRecovery,
              visibleNotice: sync.visibleNotice,
              downloadAction,
            }}
            refs={{
              directory: refs.directory,
              preview: refs.preview,
              editorInput: refs.editorInput,
              latest: refs.latest,
              filesActive: refs.filesActive,
              navigationGeneration: refs.navigationGeneration,
              inputGeneration: refs.inputGeneration,
              returnToDirectory: refs.returnToDirectory,
            }}
            actions={{
              inputPending,
              persist,
              focusContent,
              setPendingRecovery: setters.setPendingRecovery,
              setBlockedRecovery: setters.setBlockedRecovery,
              setOriginalBinding: setters.setOriginalBinding,
              setEditor: setters.setEditor,
              setManualFile: setters.setManualFile,
              setReadRequest: setters.setReadRequest,
              setRefresh: setters.setRefresh,
              setFeedback: setters.setFeedback,
              navigate: actions.navigate,
              save: actions.save,
              finishEditing: actions.finishEditing,
              reloadFile: actions.reloadFile,
              reconnectProject: actions.reconnectProject,
              checkFile: sync.checkFile,
              compositionChanged,
            }}
          />
          <VMProjectToolPanes
            desktop={desktop}
            id={id}
            hostId={hostId}
            binding={binding}
            section={section}
            windowInteractive={windowInteractive}
            windowVisible={windowVisible}
            dirty={dirty}
            hasRecovery={!!pendingRecovery || blockedRecovery}
            saving={saving}
            onOpenFile={(targetPath) =>
              void actions.openFileFromSection(
                targetPath,
                () =>
                  refs.mounted.current &&
                  !!windowInteractive &&
                  !refs.composingRef.current,
              )
            }
            onPreviewNoticeChange={setters.setPreviewNotice}
            onBackupNoticeChange={setters.setBackupNotice}
            onGitHubNoticeChange={setters.setGitHubNotice}
          />
        </Tabs>
      </div>
      <StatusBar>
        <span>
          {feedback?.kind === 'automatic'
            ? feedback.message
            : file || folder || 'Project root'}
          {dirty ? ' · Unsaved changes' : ''}
          {sync.currentNotice?.kind === 'changed' ? ' · Changed in VM' : ''}
          {pendingRecovery || blockedRecovery ? ' · Draft recovery' : ''}
        </span>
        <span title={binding?.machineId}>
          {binding
            ? `VM ${binding.machineId.replace(/^vm-/, '').slice(0, 8)}`
            : 'VM unavailable'}
        </span>
      </StatusBar>
    </div>
  );
}
