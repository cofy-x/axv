import { PixelIcon } from '@cofy-x/axv-nextstep';
import type {
  VMProject,
  VMProjectBinding,
} from '../../../shared/domains/projects/vm-api';

export interface VMProjectLocationDetailsProps {
  projectPath?: string;
  folder: string;
  id: string;
  hostId: string;
  project?: VMProject;
  binding: VMProjectBinding | null;
}

export function VMProjectLocationDetails({
  projectPath,
  folder,
  id,
  hostId,
  project,
  binding,
}: VMProjectLocationDetailsProps) {
  return (
    <details className="project-location">
      <summary
        className="ns-disclosure"
        title={projectPath || 'Project details'}
      >
        <strong>VM</strong>
        <PixelIcon name="folder" size={16} />
        <span dir="rtl">
          <bdi dir="ltr">{projectPath || 'Project root'}</bdi>
        </span>
        <span className="visually-hidden">Project details</span>
      </summary>
      <dl className="info-list">
        {project && (
          <>
            <dt>Project name</dt>
            <dd>{project.name}</dd>
          </>
        )}
        <dt>Project</dt>
        <dd>
          <code>{id}</code>
        </dd>
        <dt>Host</dt>
        <dd>
          <code>{hostId}</code>
        </dd>
        <dt>Volume</dt>
        <dd>
          <code>{binding?.volumeId || project?.volumeId || 'Unavailable'}</code>
        </dd>
        <dt>Directory in volume</dt>
        <dd>
          <code>{project?.root || 'Volume root'}</code>
        </dd>
        {folder && (
          <>
            <dt>Current folder</dt>
            <dd>
              <code>{folder}</code>
            </dd>
          </>
        )}
        <dt>VM</dt>
        <dd>
          <code>{binding?.machineId || 'Unavailable'}</code>
        </dd>
        <dt>Boot / instance</dt>
        <dd>
          <code>
            {binding
              ? `${binding.bootId} / ${binding.instanceId}`
              : 'Unavailable'}
          </code>
        </dd>
      </dl>
    </details>
  );
}
