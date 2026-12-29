import { useRef, useState } from 'react';
import { Button, Field } from '@cofy-x/axv-nextstep';
import { HostFolderChooser } from './HostFolderChooser';
import './host-project.css';

export function HostProjectForm({
  root,
  setRoot,
  busy,
  disabled = false,
  onOpen,
}: {
  root: string;
  setRoot: (value: string) => void;
  busy: boolean;
  disabled?: boolean;
  onOpen: () => void;
}) {
  const [choosingFolder, setChoosingFolder] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const locked = disabled || busy || choosingFolder;

  function closeFolderChooser() {
    setChoosingFolder(false);
    requestAnimationFrame(() => {
      if (form.current?.closest('[hidden], [inert]')) return;
      form.current
        ?.querySelector<HTMLButtonElement>('[data-folder-picker-toggle]')
        ?.focus();
    });
  }

  return (
    <>
      <form
        ref={form}
        className="project-register-form"
        aria-label="Open host folder"
        onSubmit={(event) => {
          event.preventDefault();
          if (!locked && root.trim()) onOpen();
        }}
      >
        <Field
          label="Host project directory"
          value={root}
          placeholder="/absolute/path/to/project"
          disabled={locked}
          onChange={(event) => setRoot(event.target.value)}
        />
        <div className="project-register-actions">
          <Button
            data-folder-picker-toggle
            aria-expanded={choosingFolder}
            disabled={locked}
            onClick={() => setChoosingFolder(true)}
          >
            Choose Folder
          </Button>
          <Button type="submit" primary disabled={!root.trim() || locked}>
            {busy ? 'Opening…' : 'Open'}
          </Button>
        </div>
      </form>
      {choosingFolder && (
        <HostFolderChooser
          initialPath={root}
          onCancel={closeFolderChooser}
          onChoose={(path) => {
            setRoot(path);
            closeFolderChooser();
          }}
        />
      )}
    </>
  );
}
