import { ButtonGroup, PixelIcon } from '@cofy-x/axv-nextstep';
import './vm-project-switch.css';

const views = [
  { id: 'files', label: 'Files', icon: 'project' },
  { id: 'terminal', label: 'Terminal', icon: 'guest-terminal' },
  { id: 'codex', label: 'Codex', icon: 'companion' },
] as const;
type View = (typeof views)[number]['id'];

export function VMProjectSwitch({
  current,
  files,
  terminal,
  codex,
}: {
  current: View;
  files?: () => void;
  terminal?: () => void;
  codex?: () => void;
}) {
  const actions = { files, terminal, codex };
  return (
    <ButtonGroup className="vm-project-switch" label="VM project windows">
      {views.map(({ id, label, icon }) => {
        const name = id === 'files' ? 'Project Files' : label;
        return (
          <button
            type="button"
            className="ns-button"
            key={id}
            title={name}
            aria-label={name}
            aria-pressed={id === current}
            disabled={!actions[id]}
            // Leave the user's last editor or prompt in the desktop's focus memory.
            onMouseDown={(event) => event.preventDefault()}
            onClick={actions[id]}
          >
            <PixelIcon name={icon} size={16} />
            <span>{label}</span>
          </button>
        );
      })}
    </ButtonGroup>
  );
}
