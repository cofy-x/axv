import { createPollingTask } from '../../../shared/api/polling-task';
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
  const task = createPollingTask({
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
      if (taskFinished(receipt.attempt.status)) task.stop();
    },
    onError: fail,
  });
  // Submission already returned a receipt. Delay the first status lookup too.
  const firstRead = setTimeout(() => task.start(), intervalMs);
  return () => {
    clearTimeout(firstRead);
    task.stop();
  };
}
