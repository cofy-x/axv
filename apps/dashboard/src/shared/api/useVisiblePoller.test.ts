import { describe, expect, it, vi } from 'vitest';
import { startVisiblePoller } from './useVisiblePoller';

function createEmitter<EventType extends string>() {
  const listeners = new Map<EventType, Set<() => void>>();
  return {
    addEventListener(type: EventType, listener: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: EventType, listener: () => void) {
      listeners.get(type)?.delete(listener);
    },
    emit(type: EventType) {
      for (const listener of listeners.get(type) ?? []) listener();
    },
  };
}

describe('startVisiblePoller', () => {
  it('starts while visible, aborts on hide, and resumes on show or focus', async () => {
    const emitter = createEmitter<'visibilitychange' | 'focus'>();
    let visibilityState: 'visible' | 'hidden' = 'hidden';
    const visibility = {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: emitter.addEventListener,
      removeEventListener: emitter.removeEventListener,
    };
    const signals: AbortSignal[] = [];
    const read = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
    });

    const controller = startVisiblePoller({
      enabled: true,
      intervalMs: 60_000,
      timeoutMs: 5_000,
      read,
      onError: vi.fn(),
      visibility,
      focus: emitter,
    });

    expect(read).toHaveBeenCalledTimes(0);

    visibilityState = 'visible';
    emitter.emit('visibilitychange');
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);

    emitter.emit('focus');
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(2);

    visibilityState = 'hidden';
    emitter.emit('visibilitychange');
    expect(signals.every((signal) => signal.aborted)).toBe(true);

    controller.stop();
  });

  it('respects canPoll guard without invoking read', async () => {
    const emitter = createEmitter<'visibilitychange' | 'focus'>();
    const visibility = {
      visibilityState: 'visible' as const,
      addEventListener: emitter.addEventListener,
      removeEventListener: emitter.removeEventListener,
    };
    let blocked = true;
    const read = vi.fn(async () => {});

    const controller = startVisiblePoller({
      enabled: true,
      intervalMs: 60_000,
      timeoutMs: 5_000,
      read,
      onError: vi.fn(),
      canPoll: () => !blocked,
      visibility,
      focus: emitter,
    });

    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(0);

    blocked = false;
    controller.refresh();
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    controller.stop();
  });
});
