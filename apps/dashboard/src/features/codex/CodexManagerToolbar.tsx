import { Button, IconButton } from '@cofy-x/axv-nextstep';

interface CodexManagerToolbarProps {
  canCreateSession: boolean;
  canChooseFolder: boolean;
  creating: 'default' | 'folder' | null;
  choosingFolder: boolean;
  choosingVM: boolean;
  showVMControls: boolean;
  onCreateDefault: () => void;
  onToggleFolder: () => void;
  onToggleVM: () => void;
  onRefresh: () => void;
}

export function CodexManagerToolbar({
  canCreateSession,
  canChooseFolder,
  creating,
  choosingFolder,
  choosingVM,
  showVMControls,
  onCreateDefault,
  onToggleFolder,
  onToggleVM,
  onRefresh,
}: CodexManagerToolbarProps) {
  return (
    <div className="app-toolbar codex-manager-toolbar">
      <Button primary disabled={!canCreateSession} onClick={onCreateDefault}>
        {creating === 'default' ? 'Starting…' : 'New Session'}
      </Button>
      <Button
        disabled={!canChooseFolder}
        aria-expanded={choosingFolder}
        aria-controls="codex-folder-picker"
        onClick={onToggleFolder}
      >
        New in Folder
        <span className="codex-folder-chevron" aria-hidden="true" />
      </Button>
      {showVMControls && (
        <Button
          aria-expanded={choosingVM}
          aria-controls="codex-vm-picker"
          onClick={onToggleVM}
        >
          New in VM
          <span className="codex-folder-chevron" aria-hidden="true" />
        </Button>
      )}
      <div className="codex-manager-tools">
        <IconButton icon="refresh" label="Refresh" onClick={onRefresh} />
      </div>
    </div>
  );
}
