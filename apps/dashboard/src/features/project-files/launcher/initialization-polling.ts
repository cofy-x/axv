import { SerialPoller } from '../../../shared/api/serial-poller';
import { verifyInitializationReceipt } from './vm-init-api';
import type { VMProjectInitialization } from './vm-init-api';
import {
  taskFinished,
  vmTasksAPI,
} from '../../../shared/domains/projects/vm-task-api';
import type { VMTaskResult } from '../../../shared/domains/projects/vm-task-api';

export function acceptInitializationReceipt(
  current: VMTaskResult | null,
  next: VMTaskResult,
) {
  return current?.attempt.id === next.attempt.id &&
    taskFinished(current.attempt.status)
    ? current
    : next;
}

export function startInitializationPolling(
  submission: VMProjectInitialization,
  receive: (receipt: VMTaskResult) => void,
  fail: (error: unknown) => void,
) {
  const intervalMs = 1500;
  const poller = new SerialPoller({
    intervalMs,
    timeoutMs: 30000,
    async read({ signal }) {
      const result = await vmTasksAPI.recover(
        submission.binding.projectId,
        submission.binding.hostId,
        submission.requestId,
        signal,
      );
      signal.throwIfAborted();
      const receipt = verifyInitializationReceipt(result, submission);
      receive(receipt);
      if (taskFinished(receipt.attempt.status)) poller.stop();
    },
    onError: fail,
  });
  // Submission already returned a receipt. Delay the first status lookup too.
  const firstRead = setTimeout(() => poller.start(), intervalMs);
  return () => {
    clearTimeout(firstRead);
    poller.stop();
  };
}
