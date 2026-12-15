import { useEffect, useState } from 'react';
import { Button, Field, PixelIcon } from '@cofy-x/axv-nextstep';
import type { IconName } from '@cofy-x/axv-nextstep';
import type { AppRecord, ServiceTargetType, UpsertServiceInput } from './types';

const SERVICE_ICONS: IconName[] = [
  'network',
  'sliders',
  'computer',
  'virtual-machine',
  'terminal',
  'project',
  'code-review',
  'clock',
  'notes',
  'checklist',
  'folder',
  'gallery',
  'cloud-tunnel',
  'inspector',
  'companion',
];

function slugifyAppId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug ? `service.${slug}` : '';
}

interface ServiceAppPanelProps {
  panelId: string;
  open: boolean;
  disabled: boolean;
  editing?: AppRecord;
  onClose: () => void;
  onSave: (input: UpsertServiceInput) => void;
}

export function ServiceAppPanel({
  panelId,
  open,
  disabled,
  editing,
  onClose,
  onSave,
}: ServiceAppPanelProps) {
  const [targetType, setTargetType] = useState<ServiceTargetType>('local');
  const [title, setTitle] = useState('');
  const [id, setId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState<IconName>('network');
  const [windowMode, setWindowMode] = useState<'single' | 'multi'>('single');
  const [port, setPort] = useState('3000');
  const [path, setPath] = useState('/');
  const [projectId, setProjectId] = useState('');
  const [projectName, setProjectName] = useState('');
  const [url, setUrl] = useState('');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (!open) return;
    setLocalError('');
    if (editing?.kind === 'service' && editing.service) {
      setTargetType(editing.service.targetType);
      setTitle(editing.title);
      setId(editing.id);
      setIdTouched(true);
      setDescription(editing.description ?? '');
      setIcon(editing.icon ?? 'network');
      setWindowMode(editing.window.mode);
      setPort(editing.service.port ? String(editing.service.port) : '3000');
      setPath(editing.service.path || '/');
      setProjectId(editing.service.projectId || '');
      setProjectName(editing.service.projectName || '');
      setUrl(editing.service.url || '');
      setRemoteUrl(editing.service.remoteUrl || '');
    } else {
      setTargetType('local');
      setTitle('');
      setId('');
      setIdTouched(false);
      setDescription('');
      setIcon('network');
      setWindowMode('single');
      setPort('3000');
      setPath('/');
      setProjectId('');
      setProjectName('');
      setUrl('');
      setRemoteUrl('');
    }
  }, [editing, open]);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setLocalError('');
    const trimmedTitle = title.trim();
    const trimmedId = id.trim();
    if (!trimmedTitle) {
      setLocalError('Provide a display title for the service app.');
      return;
    }
    if (!trimmedId) {
      setLocalError('Provide a namespaced app ID such as service.my-tool.');
      return;
    }

    let service: UpsertServiceInput['service'];
    if (targetType === 'local') {
      const parsedPort = Number(port);
      if (
        !Number.isInteger(parsedPort) ||
        parsedPort < 1024 ||
        parsedPort > 65535
      ) {
        setLocalError('Local port must be an integer between 1024 and 65535.');
        return;
      }
      service = {
        targetType: 'local',
        port: parsedPort,
        path: path.trim() || '/',
        ...(remoteUrl.trim() ? { remoteUrl: remoteUrl.trim() } : {}),
      };
    } else if (targetType === 'vm') {
      const parsedPort = Number(port);
      if (!projectId.trim()) {
        setLocalError('Provide the VM project ID.');
        return;
      }
      if (
        !Number.isInteger(parsedPort) ||
        parsedPort < 1024 ||
        parsedPort > 65535
      ) {
        setLocalError(
          'VM service port must be an integer between 1024 and 65535.',
        );
        return;
      }
      service = {
        targetType: 'vm',
        projectId: projectId.trim(),
        ...(projectName.trim() ? { projectName: projectName.trim() } : {}),
        port: parsedPort,
        path: path.trim() || '/',
        ...(remoteUrl.trim() ? { remoteUrl: remoteUrl.trim() } : {}),
      };
    } else {
      if (!url.trim().startsWith('https://')) {
        setLocalError('External service URL must start with https://.');
        return;
      }
      service = {
        targetType: 'url',
        url: url.trim(),
      };
    }

    onSave({
      id: trimmedId,
      title: trimmedTitle,
      ...(description.trim() ? { description: description.trim() } : {}),
      icon,
      window: {
        mode: windowMode,
        defaultWidth: editing?.window.defaultWidth || 780,
        defaultHeight: editing?.window.defaultHeight || 560,
      },
      service,
      ...(editing ? { expectedGeneration: editing.generation } : {}),
    });
  }

  return (
    <section
      className="applications-add-panel"
      id={panelId}
      hidden={!open}
      aria-labelledby={`${panelId}-heading`}
    >
      <div className="applications-panel-heading">
        <h2 id={`${panelId}-heading`}>
          {editing ? `Edit ${editing.title}` : 'Connect a service app'}
        </h2>
        <Button onClick={onClose}>Close</Button>
      </div>
      <p className="applications-meta">
        Bind a local loopback server, a VM project service, or an external HTTPS
        web app as a first-class desktop window. Local and VM services open on
        isolated <code>.localhost</code> origins.
      </p>

      <form className="applications-service-form" onSubmit={handleSubmit}>
        <div
          className="applications-service-targets"
          role="radiogroup"
          aria-label="Service target type"
        >
          {(
            [
              ['local', 'Local service (127.0.0.1)'],
              ['vm', 'VM project service'],
              ['url', 'External HTTPS URL'],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              type="button"
              primary={targetType === value}
              disabled={disabled}
              onClick={() => setTargetType(value)}
            >
              {label}
            </Button>
          ))}
        </div>

        <div className="applications-service-grid">
          <Field
            label="Title"
            value={title}
            placeholder="e.g. Local Admin"
            disabled={disabled}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setTitle(next);
              if (!idTouched && !editing) {
                setId(slugifyAppId(next));
              }
            }}
          />
          <Field
            label="App ID"
            value={id}
            placeholder="service.local-admin"
            disabled={disabled || !!editing}
            onChange={(event) => {
              setIdTouched(true);
              setId(event.currentTarget.value);
            }}
          />
        </div>

        <Field
          label="Description (optional)"
          value={description}
          placeholder="Short note shown in Application Manager"
          disabled={disabled}
          onChange={(event) => setDescription(event.currentTarget.value)}
        />

        {targetType === 'local' && (
          <div className="applications-service-grid">
            <Field
              label="Loopback port (1024–65535)"
              type="number"
              min={1024}
              max={65535}
              value={port}
              disabled={disabled}
              onChange={(event) => setPort(event.currentTarget.value)}
            />
            <Field
              label="Path"
              value={path}
              placeholder="/"
              disabled={disabled}
              onChange={(event) => setPath(event.currentTarget.value)}
            />
          </div>
        )}

        {targetType === 'vm' && (
          <>
            <div className="applications-service-grid">
              <Field
                label="VM project ID"
                value={projectId}
                placeholder="project-id"
                disabled={disabled}
                onChange={(event) => setProjectId(event.currentTarget.value)}
              />
              <Field
                label="Project label (optional)"
                value={projectName}
                placeholder="my-repo"
                disabled={disabled}
                onChange={(event) => setProjectName(event.currentTarget.value)}
              />
            </div>
            <div className="applications-service-grid">
              <Field
                label="Guest port (1024–65535)"
                type="number"
                min={1024}
                max={65535}
                value={port}
                disabled={disabled}
                onChange={(event) => setPort(event.currentTarget.value)}
              />
              <Field
                label="Path"
                value={path}
                placeholder="/"
                disabled={disabled}
                onChange={(event) => setPath(event.currentTarget.value)}
              />
            </div>
          </>
        )}

        {targetType === 'url' ? (
          <Field
            label="HTTPS URL"
            type="url"
            value={url}
            placeholder="https://tool.example.com"
            disabled={disabled}
            onChange={(event) => setUrl(event.currentTarget.value)}
          />
        ) : (
          <Field
            label="Remote HTTPS URL fallback (optional)"
            type="url"
            value={remoteUrl}
            placeholder="https://published-app.example.com"
            disabled={disabled}
            onChange={(event) => setRemoteUrl(event.currentTarget.value)}
          />
        )}

        <div className="applications-service-meta-row">
          <label className="applications-select-field">
            <span>Icon</span>
            <span className="applications-icon-picker">
              <PixelIcon name={icon} size={20} />
              <select
                className="ns-field-input"
                value={icon}
                disabled={disabled}
                onChange={(event) =>
                  setIcon(event.currentTarget.value as IconName)
                }
              >
                {SERVICE_ICONS.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </span>
          </label>
          <label className="applications-select-field">
            <span>Windows</span>
            <select
              className="ns-field-input"
              value={windowMode}
              disabled={disabled}
              onChange={(event) =>
                setWindowMode(event.currentTarget.value as 'single' | 'multi')
              }
            >
              <option value="single">Single window</option>
              <option value="multi">Multi-window</option>
            </select>
          </label>
        </div>

        {localError && (
          <p className="app-error" role="alert">
            {localError}
          </p>
        )}

        <div className="applications-actions">
          <Button type="button" disabled={disabled} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" primary disabled={disabled}>
            {editing ? 'Save changes' : 'Add service app'}
          </Button>
        </div>
      </form>
    </section>
  );
}
