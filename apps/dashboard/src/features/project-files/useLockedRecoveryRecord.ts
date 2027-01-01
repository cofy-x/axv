import { useCallback, useEffect, useRef, useState } from 'react';
import { replaceVMRecoveryRecord } from './vm-workflow-recovery';

interface RecoverySnapshot<T> {
  key: string;
  raw: string | null;
  pending: T | null;
  error: string;
}

const defaultDescribe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function readRecoveryRecord<T>(
  key: string,
  parse: (raw: string) => T,
  onReadError: (error: unknown) => string,
): RecoverySnapshot<T> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
    return {
      key,
      raw,
      pending: raw === null ? null : parse(raw),
      error: '',
    };
  } catch (error) {
    return {
      key,
      raw,
      pending: null,
      error: onReadError(error),
    };
  }
}

export interface UseLockedRecoveryRecordOptions<T> {
  key: string;
  parse: (raw: string) => T;
  onReadError?: (error: unknown) => string;
  staleRecordMessage?: string;
}

/**
 * Manages a single localStorage recovery record serialized through Web Locks
 * and protected by compare-and-swap against concurrent tab updates.
 */
export function useLockedRecoveryRecord<T>({
  key,
  parse,
  onReadError = defaultDescribe,
  staleRecordMessage,
}: UseLockedRecoveryRecordOptions<T>) {
  const parseRef = useRef(parse);
  parseRef.current = parse;
  const onReadErrorRef = useRef(onReadError);
  onReadErrorRef.current = onReadError;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const [snapshot, setSnapshot] = useState<RecoverySnapshot<T>>(() =>
    readRecoveryRecord(key, parse, onReadError),
  );
  const retainedRaw = useRef<string | null>(snapshot.raw);

  useEffect(() => {
    if (snapshot.key === key) return;
    const next = readRecoveryRecord(
      key,
      parseRef.current,
      onReadErrorRef.current,
    );
    retainedRaw.current = next.raw;
    setSnapshot(next);
  }, [key, snapshot.key]);

  const persist = useCallback(
    async (next: T | null, expected = retainedRaw.current) => {
      if (staleRecordMessage && expected !== retainedRaw.current)
        throw new Error(staleRecordMessage);
      const raw = next === null ? null : JSON.stringify(next);
      await replaceVMRecoveryRecord(key, expected, raw);
      retainedRaw.current = raw;
      if (mounted.current) setSnapshot({ key, raw, pending: next, error: '' });
      return raw;
    },
    [key, staleRecordMessage],
  );

  const clearRecoveryError = useCallback(() => {
    setSnapshot((current) =>
      current.error ? { ...current, error: '' } : current,
    );
  }, []);

  return {
    pending: snapshot.pending,
    raw: snapshot.raw,
    retainedRaw,
    recoveryError: snapshot.error,
    blocked: !!snapshot.error,
    persist,
    clearRecoveryError,
  };
}
