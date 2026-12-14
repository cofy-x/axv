import { continueConversation } from '../../shared/desktop/codex-continuation';
import { hostCodexSessions } from '../../shared/domains/codex/session-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import { APIError } from '../../shared/api/http';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import { confirmEndSession } from './actions';
import {
  CodexResumeRequests,
  launchRejectedBeforeStart,
} from '../../shared/domains/codex/continuation-requests';

const previous: CodexSessionRecord = {
  id: 'session',
  runId: 'old-run',
  target: 'host',
  projectPath: '/home/user/project',
  title: 'Saved work',
  metadataRevision: 1,
  tmuxSession: 'axv-codex-old-run',
  tmuxSocket: '/tmp/tmux-test/default',
  attachCommand: 'tmux attach-session -t axv-codex-old-run',
  status: 'ended',
  createdAt: '2026-10-16T00:00:00Z',
  connections: 0,
  conversationId: 'official-thread',
  continuation: { state: 'available' },
};
const running: CodexSessionRecord = {
  ...previous,
  runId: 'new-run',
  tmuxSession: 'axv-codex-new-run',
  status: 'starting',
  continuation: { state: 'active', activeRunId: 'new-run' },
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('explicit Codex conversation continuation', () => {
  it('shares a continuation before transport setup can synchronously request it again', async () => {
    const requests = new CodexResumeRequests();
    let repeated: Promise<CodexSessionRecord> | undefined;
    const resume = vi
      .spyOn(hostCodexSessions, 'resume')
      .mockImplementationOnce(() => {
        repeated = requests.resume(previous);
        return Promise.resolve(running);
      })
      .mockResolvedValue(running);
    const first = requests.resume(previous);
    expect(repeated).toBe(first);
    await first;
    expect(resume).toHaveBeenCalledOnce();
  });

  it('keeps a fresh failed continuation visible as a startup error', async () => {
    vi.spyOn(hostCodexSessions, 'get').mockResolvedValue(previous);
    vi.spyOn(hostCodexSessions, 'resume').mockResolvedValue({
      ...running,
      status: 'failed',
      reason: 'The provider could not start.',
      continuation: { state: 'available' },
    });
    const dialog = vi
      .fn<DesktopAPI['dialog']>()
      .mockResolvedValue({ button: 'continue', value: '' });
    await expect(
      continueConversation({ dialog }, previous, new CodexResumeRequests()),
    ).rejects.toThrow('The provider could not start.');
  });

  it('checks the latest run for confirmation but creates nothing when cancelled', async () => {
    vi.spyOn(hostCodexSessions, 'get').mockResolvedValue(previous);
    const resume = vi.spyOn(hostCodexSessions, 'resume');
    const dialog = vi.fn<DesktopAPI['dialog']>().mockResolvedValue(null);
    expect(
      await continueConversation(
        { dialog },
        previous,
        new CodexResumeRequests(),
      ),
    ).toBeNull();
    expect(dialog).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
  });

  it('opens an existing active run without confirming or creating another process', async () => {
    vi.spyOn(hostCodexSessions, 'get').mockResolvedValue(running);
    const resume = vi.spyOn(hostCodexSessions, 'resume');
    const dialog = vi.fn<DesktopAPI['dialog']>();
    expect(
      await continueConversation(
        { dialog },
        previous,
        new CodexResumeRequests(),
      ),
    ).toBe(running);
    expect(dialog).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });

  it('rejects a read for a different conversation before confirming a new run', async () => {
    vi.spyOn(hostCodexSessions, 'get').mockResolvedValue({
      ...previous,
      id: 'other-session',
    });
    const resume = vi.spyOn(hostCodexSessions, 'resume');
    const dialog = vi.fn<DesktopAPI['dialog']>();
    await expect(
      continueConversation({ dialog }, previous, new CodexResumeRequests()),
    ).rejects.toThrow('different conversation');
    expect(dialog).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });

  it('uses the explicitly checked latest ended run and preserves the old window record', async () => {
    const latest = {
      ...previous,
      runId: 'later-ended-run',
      archivedAt: '2026-10-16T01:00:00Z',
    };
    vi.spyOn(hostCodexSessions, 'get').mockResolvedValue(latest);
    const resume = vi
      .spyOn(hostCodexSessions, 'resume')
      .mockResolvedValue(running);
    const dialog = vi
      .fn<DesktopAPI['dialog']>()
      .mockResolvedValue({ button: 'continue', value: '' });
    expect(
      await continueConversation(
        { dialog },
        previous,
        new CodexResumeRequests(),
      ),
    ).toBe(running);
    expect(resume).toHaveBeenCalledExactlyOnceWith(
      'session',
      expect.any(String),
      'later-ended-run',
    );
    expect(previous.runId).toBe('old-run');
    expect(previous.status).toBe('ended');
  });

  it('retains an unknown request outcome and its expected run across an explicit retry', async () => {
    const resume = vi
      .spyOn(hostCodexSessions, 'resume')
      .mockRejectedValueOnce(new TypeError('Network connection lost'))
      .mockResolvedValueOnce(running);
    const requests = new CodexResumeRequests();
    await expect(requests.resume(previous)).rejects.toThrow(
      'Network connection lost',
    );
    expect(requests.pending(previous.id)).toBeDefined();
    expect(
      await requests.resume({ ...previous, runId: 'a-newer-observation' }),
    ).toBe(running);
    expect(resume.mock.calls[1]).toEqual(resume.mock.calls[0]);
    expect(requests.pending(previous.id)).toBeUndefined();
  });

  it('retains an unconfirmed VM request independently of the same conversation ID on the desktop', async () => {
    const requests = new CodexResumeRequests('captured-database');
    const vm: CodexSessionRecord = {
      ...previous,
      target: 'vm',
      hostId: 'vm-host',
      machineId: 'machine',
    };
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ session: previous }))
      .mockResolvedValueOnce(Response.json({ session: running }));
    await expect(requests.resume(vm)).rejects.toThrow(
      'did not confirm a new run',
    );
    const host = vi
      .spyOn(hostCodexSessions, 'resume')
      .mockResolvedValue(running);
    await requests.resume(previous);
    expect(host).toHaveBeenCalledExactlyOnceWith(
      'session',
      expect.any(String),
      'old-run',
      'captured-database',
    );
    await expect(
      requests.resume({ ...vm, runId: 'newly-observed-run' }),
    ).resolves.toMatchObject({ runId: running.runId });
    expect(fetch.mock.calls[1][1]?.body).toBe(fetch.mock.calls[0][1]?.body);
    for (const [, init] of fetch.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get('X-AXV-Host-ID')).toBe(vm.hostId);
      expect(headers.has('X-AXV-Database-ID')).toBe(false);
    }
  });

  it('allows a new explicit attempt after a definite pre-launch refusal or failed run', async () => {
    const failed = {
      ...running,
      status: 'failed' as const,
      continuation: { state: 'available' as const },
    };
    const resume = vi
      .spyOn(hostCodexSessions, 'resume')
      .mockRejectedValueOnce(
        new APIError('All slots are in use.', 503, 'codex_limit'),
      )
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce({ ...running, runId: 'retry-run' });
    const requests = new CodexResumeRequests();
    await expect(requests.resume(previous)).rejects.toThrow('All slots');
    expect(requests.pending(previous.id)).toBeUndefined();
    expect(await requests.resume(previous)).toBe(failed);
    expect(requests.pending(previous.id)).toBeUndefined();
    await requests.resume(failed);
    expect(new Set(resume.mock.calls.map((call) => call[1])).size).toBe(3);
    expect(resume.mock.calls[2][2]).toBe(failed.runId);
  });

  it('reports unavailable history without silently starting a new conversation', async () => {
    vi.spyOn(hostCodexSessions, 'get').mockResolvedValue({
      ...previous,
      conversationId: undefined,
      continuation: {
        state: 'unavailable',
        reason: 'Saved history was not found.',
      },
    });
    const resume = vi.spyOn(hostCodexSessions, 'resume');
    const create = vi.spyOn(hostCodexSessions, 'create');
    const dialog = vi.fn<DesktopAPI['dialog']>();
    await expect(
      continueConversation({ dialog }, previous, new CodexResumeRequests()),
    ).rejects.toThrow('Saved history was not found.');
    expect(dialog).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps End Session bound to the old run even after a new run exists', async () => {
    const end = vi.spyOn(hostCodexSessions, 'end').mockResolvedValue(previous);
    const get = vi.spyOn(hostCodexSessions, 'get');
    const dialog = vi
      .fn<DesktopAPI['dialog']>()
      .mockResolvedValue({ button: 'end', value: '' });
    await confirmEndSession(
      { dialog },
      { ...previous, continuation: running.continuation },
    );
    expect(end).toHaveBeenCalledExactlyOnceWith('session', 'old-run');
    expect(get).not.toHaveBeenCalled();
  });

  it('preserves pending request IDs across reconciliation cleanup failures and database_changed', () => {
    expect(
      launchRejectedBeforeStart(
        new APIError('Cleanup pending', 503, 'codex_cleanup_pending'),
      ),
    ).toBe(false);
    expect(
      launchRejectedBeforeStart(
        new APIError(
          'Ownership unavailable',
          503,
          'codex_ownership_unavailable',
        ),
      ),
    ).toBe(false);
    expect(
      launchRejectedBeforeStart(
        new APIError('Database changed', 409, 'database_changed'),
      ),
    ).toBe(false);
  });
});
