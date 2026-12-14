import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { reviewError } from './api';
import type { ReviewSnapshot } from './api';

export interface ReviewMutationContext {
  disabled: boolean;
  operation: MutableRefObject<AbortController | null>;
  poller: MutableRefObject<{ start: () => void; stop: () => void } | null>;
  setSnapshot: Dispatch<SetStateAction<ReviewSnapshot | undefined>>;
  setBusy: Dispatch<SetStateAction<string>>;
  setNotice: Dispatch<SetStateAction<string>>;
  setActionError: Dispatch<SetStateAction<string>>;
  setReviewRefresh: Dispatch<SetStateAction<number>>;
}

export type ReviewMutationRunner = <Result extends ReviewSnapshot>(
  label: string,
  request: (signal: AbortSignal) => Promise<Result>,
  onSuccess?: (value: Result) => void,
  onError?: (message: string) => void,
) => Promise<void>;

export function useReviewMutation({
  disabled,
  operation,
  poller,
  setSnapshot,
  setBusy,
  setNotice,
  setActionError,
  setReviewRefresh,
}: ReviewMutationContext): ReviewMutationRunner {
  return async function change<Result extends ReviewSnapshot>(
    label: string,
    request: (signal: AbortSignal) => Promise<Result>,
    onSuccess?: (value: Result) => void,
    onError: (message: string) => void = setActionError,
  ) {
    if (disabled || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    poller.current?.stop();
    setBusy(label);
    setNotice('');
    setActionError('');
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(15000),
      ]);
      const value = await request(signal);
      signal.throwIfAborted();
      setSnapshot(value);
      setReviewRefresh((previous) => previous + 1);
      onSuccess?.(value);
    } catch (error) {
      if (!controller.signal.aborted) onError(reviewError(error));
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) {
        setBusy('');
        poller.current?.start();
      }
    }
  };
}
