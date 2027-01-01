import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';

/** Tracks component mount lifetime across async continuations. */
export function useMountedRef(): MutableRefObject<boolean> {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
