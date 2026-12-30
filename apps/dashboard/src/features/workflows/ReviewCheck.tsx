import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { Run } from './types';

export const hostAccess =
  'Runs as you, with access to the network and files outside this project.';

export async function confirmHostCheck(desktop: DesktopAPI, run: Run) {
  const node = run.definition.nodes[run.index];
  if (run.status !== 'approval' || node?.kind !== 'command') return false;
  const answer = await desktop.dialog({
    title: 'Run host check?',
    size: 'wide',
    showIcon: false,
    message: (
      <div className="wf-stack wf-authorization">
        <div>
          <strong>
            Iteration {run.iteration} · {node.name}
          </strong>
          <code>{run.root}</code>
        </div>
        <div className="wf-caution">
          <pre className="wf-command-box">{JSON.stringify(node.command)}</pre>
          {hostAccess}
        </div>
        <p>{node.criteria}</p>
      </div>
    ),
    buttons: [
      { label: 'Cancel', value: 'cancel', cancel: true, default: true },
      { label: 'Run once', value: 'approve' },
    ],
  });
  return answer?.button === 'approve';
}
