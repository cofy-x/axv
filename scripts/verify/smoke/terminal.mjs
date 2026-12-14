import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';

export async function connectTerminal(
  ctx,
  base,
  path = '/api/terminal?cols=80&rows=24',
) {
  const { databaseIdentities, terminalSockets, until } = ctx;
  const url = new URL(path, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  // Node 24's built-in WebSocket accepts handshake headers in WebSocketInit.
  const socket = new WebSocket(url, {
    headers: {
      Origin: base,
      'X-AXV-Database-ID': databaseIdentities.get(base),
    },
  });
  socket.binaryType = 'arraybuffer';
  const session = {
    socket,
    ready: false,
    closed: false,
    code: null,
    output: '',
    error: '',
  };
  const decoder = new TextDecoder();
  terminalSockets.add(session);
  socket.addEventListener('message', ({ data }) => {
    if (typeof data === 'string') {
      const control = JSON.parse(data);
      if (control.ready) session.ready = true;
      if (control.error) session.error = control.error;
    } else session.output += decoder.decode(data, { stream: true });
  });
  socket.addEventListener('error', () => {
    session.error = 'WebSocket connection failed';
  });
  socket.addEventListener('close', ({ code }) => {
    session.closed = true;
    session.code = code;
    terminalSockets.delete(session);
  });
  await until(
    () => session.ready || session.closed || session.error,
    'terminal ready',
  );
  assert.equal(session.error, '', session.output);
  assert.equal(session.ready, true, 'The server must acknowledge a real PTY.');
  return session;
}

function shellInput(session, command) {
  session.socket.send(Buffer.from(command));
}

async function codexState(ctx, connection, tag) {
  shellInput(connection, `inspect ${tag}\r`);
  // tmux may end a rendered row with a cursor escape rather than CR/LF.
  // Require that boundary so a partial WebSocket frame cannot count as state.
  const boundary = `[\\r\\n${String.fromCharCode(27)}]`;
  const pattern = new RegExp(
    `STATE ${tag} pid=(\\d+) value=([^\\r\\n${String.fromCharCode(27)}]+)(?=${boundary})`,
  );
  await ctx.until(
    () => pattern.test(connection.output),
    `Codex fixture state ${tag}`,
    () => JSON.stringify(connection.output.slice(-2000)),
  );
  const match = connection.output.match(pattern);
  return { pid: Number(match[1]), value: match[2] };
}

async function codexActivity(ctx, base, session, state) {
  let activity;
  await ctx.until(
    async () => {
      const current = await ctx.json(
        base,
        `/host/codex/sessions/${session.id}/runs/${session.runId}`,
      );
      activity = current.session.activity;
      return activity?.state === state;
    },
    `Codex exact-run activity is ${state}`,
    () => JSON.stringify(activity),
  );
  return activity;
}

function activityContent(activity) {
  const { observation, ...content } = activity;
  assert.equal(typeof observation.instanceId, 'string');
  assert.ok(observation.instanceId.length > 0);
  assert.ok(Number.isSafeInteger(observation.revision));
  assert.ok(observation.revision > 0);
  return content;
}

async function codexTerminal(ctx, base, session) {
  let connection;
  try {
    connection = await connectTerminal(
      ctx,
      base,
      `/api/host/codex/sessions/${session.id}/runs/${session.runId}/terminal?cols=80&rows=24`,
    );
  } catch (error) {
    const current = await ctx.json(
      base,
      `/host/codex/sessions/${session.id}/runs/${session.runId}`,
    );
    throw new Error(
      `Codex terminal connection failed for exact run: ${JSON.stringify(current)}`,
      { cause: error },
    );
  }
  await ctx.until(
    () =>
      connection.output.includes('codex-test>') ||
      connection.closed ||
      connection.error,
    'Codex fixture is ready for input',
    () => JSON.stringify(connection.output.slice(-2000)),
  );
  assert.equal(connection.error, '', connection.output);
  assert.equal(connection.closed, false, connection.output);
  return connection;
}

export async function codexSmoke(ctx, base) {
  const { fetchBounded, json, until } = ctx;
  const codex = ctx.getCodex();
  if (!codex) return null;
  const info = await json(base, '/host/codex/info');
  assert.equal(info.ready, true, JSON.stringify(info));
  assert.equal(info.installed, true);
  assert.equal(info.defaultProjectPath, codex.defaultProjectPath);
  assert.equal(info.configPath, codex.configPath);
  assert.equal(info.network.proxySource, 'environment');
  assert.ok(info.network.proxy.includes('127.0.0.1:17890'));
  assert.ok(!JSON.stringify(info).includes('fixture-password'));
  assert.ok(!JSON.stringify(info).includes('fixture-user'));
  const configText = await readFile(codex.configPath, 'utf8');
  assert.equal(typeof JSON.parse(configText), 'object');
  await assert.rejects(access(codex.defaultProjectPath));
  const directories = await json(
    base,
    `/host/directories?path=${encodeURIComponent(codex.projectPath)}`,
  );
  assert.equal(directories.path, codex.projectPath);
  assert.ok(directories.directories.some((folder) => folder.name === 'nested'));
  const request = { requestId: randomUUID() };
  const { session } = await json(base, '/host/codex/sessions', 'POST', request);
  assert.equal(session.projectPath, codex.defaultProjectPath);
  assert.ok(session.tmuxSession.startsWith('axv-codex-'));
  assert.ok(session.tmuxSession.endsWith(session.runId));
  assert.ok(session.tmuxSocket.endsWith(`/${codex.tmuxSocket}`));
  assert.ok(session.attachCommand.includes(session.tmuxSession));
  assert.ok(session.attachCommand.includes(codex.tmuxSocket));
  assert.deepEqual(
    (await codex.listTmuxSessions()).sort(),
    [session.tmuxSession, 'fixture-sentinel'].sort(),
  );
  await codex.verifyIsolation();
  await access(codex.defaultProjectPath);
  const repeated = await json(base, '/host/codex/sessions', 'POST', request);
  assert.equal(
    repeated.session.id,
    session.id,
    'Create retries must be idempotent.',
  );
  const first = await codexTerminal(ctx, base, session);
  await until(async () => {
    const current = (await json(base, `/host/codex/sessions/${session.id}`))
      .session;
    if (current.status !== 'running' || !current.conversationId) return false;
    Object.assign(session, current);
    return true;
  }, 'official Codex conversation is identified');
  shellInput(first, 'network\r');
  await until(
    () => first.output.includes(`NETWORK ${codex.networkDigest}`),
    'Codex inherits explicit proxy environment',
  );
  shellInput(first, 'state survives-restart\r');
  const original = await codexState(ctx, first, 'original');
  assert.equal(original.value, 'survives-restart');
  const peer = await codexTerminal(ctx, base, session);
  assert.deepEqual(await codexState(ctx, peer, 'peer'), original);
  assert.equal(
    first.closed,
    false,
    'A second client must not detach the first.',
  );
  first.socket.close();
  peer.socket.close();
  await until(() => first.closed && peer.closed, 'Codex clients detach');
  const detached = await json(base, `/host/codex/sessions/${session.id}`);
  assert.equal(detached.session.status, 'running');
  const reattached = await codexTerminal(ctx, base, session);
  assert.deepEqual(await codexState(ctx, reattached, 'reattached'), original);
  const { session: renamed } = await json(
    base,
    `/host/codex/sessions/${session.id}`,
    'PATCH',
    { revision: session.metadataRevision, title: 'Production acceptance' },
  );
  assert.equal(renamed.title, 'Production acceptance');
  assert.equal(renamed.tmuxSession, session.tmuxSession);
  assert.equal(renamed.tmuxSocket, session.tmuxSocket);
  const { session: archived } = await json(
    base,
    `/host/codex/sessions/${session.id}`,
    'PATCH',
    { revision: renamed.metadataRevision, archived: true },
  );
  assert.ok(archived.archivedAt);
  assert.equal(archived.status, 'running');
  assert.deepEqual(
    await codexState(ctx, reattached, 'after-metadata'),
    original,
  );
  const conflict = await fetchBounded(
    `${base}/api/host/codex/sessions/${session.id}`,
    {
      method: 'PATCH',
      headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        revision: session.metadataRevision,
        title: 'Stale name',
      }),
    },
  );
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'metadata_conflict');
  const independent = await json(base, '/host/codex/sessions', 'POST', {
    requestId: randomUUID(),
    projectPath: codex.projectPath,
  });
  assert.equal(independent.session.projectPath, codex.projectPath);
  assert.equal(independent.session.tmuxSocket, session.tmuxSocket);
  const other = await codexTerminal(ctx, base, independent.session);
  const otherState = await codexState(ctx, other, 'independent');
  assert.notEqual(otherState.pid, original.pid);
  assert.equal(otherState.value, 'initial');
  shellInput(other, 'message desktop-independent activity\r');
  await codexActivity(ctx, base, independent.session, 'working');
  shellInput(other, 'activity approval\r');
  const offlineActivity = await codexActivity(
    ctx,
    base,
    independent.session,
    'waiting_approval',
  );
  other.socket.close();
  await until(() => other.closed, 'independent Codex client detaches');
  assert.deepEqual(await codexState(ctx, reattached, 'unaffected'), original);
  const recent = await json(base, '/host/codex/projects');
  assert.deepEqual(
    recent.projects.map((project) => project.path),
    [codex.projectPath, codex.defaultProjectPath],
  );
  shellInput(reattached, 'message production activity persistence\r');
  const working = await codexActivity(ctx, base, session, 'working');
  assert.equal(working.needsAttention, false);
  shellInput(reattached, 'activity approval\r');
  const waiting = await codexActivity(ctx, base, session, 'waiting_approval');
  assert.equal(waiting.needsAttention, true);
  assert.equal(waiting.turnId, working.turnId);
  assert.ok(waiting.sequence > working.sequence);
  shellInput(reattached, 'activity resolve\r');
  const resolved = await codexActivity(ctx, base, session, 'working');
  assert.equal(resolved.turnId, waiting.turnId);
  assert.ok(resolved.sequence > waiting.sequence);
  shellInput(reattached, 'activity fail\r');
  const failed = await codexActivity(ctx, base, session, 'failed');
  assert.equal(failed.needsAttention, true);
  assert.equal(failed.turnId, working.turnId);
  assert.ok(failed.sequence > resolved.sequence);
  const { session: reviewed } = await json(
    base,
    `/host/codex/sessions/${session.id}/runs/${session.runId}/activity/review`,
    'POST',
    { eventId: failed.eventId },
  );
  assert.deepEqual(activityContent(reviewed.activity), {
    ...activityContent(failed),
    needsAttention: false,
  });
  reattached.socket.close();
  await until(() => reattached.closed, 'reviewed Codex client detaches');
  assert.deepEqual(
    activityContent(await codexActivity(ctx, base, session, 'failed')),
    activityContent(reviewed.activity),
    'Activity and its exact-event review survive terminal detachment.',
  );
  return {
    id: session.id,
    runId: session.runId,
    conversationId: session.conversationId,
    configText,
    title: archived.title,
    archivedAt: archived.archivedAt,
    metadataRevision: archived.metadataRevision,
    projects: recent.projects,
    activity: reviewed.activity,
    offline: { ...independent.session, activity: offlineActivity },
    ...original,
  };
}

export async function resumedCodexSmoke(ctx, base, previous, networkDigest) {
  const { json, until } = ctx;
  const codex = ctx.getCodex();
  if (!previous) return;
  const listed = await json(base, '/host/codex/sessions');
  assert.ok(
    listed.sessions.some(
      (session) => session.id === previous.id && session.status === 'running',
    ),
  );
  const persisted = listed.sessions.find(
    (session) => session.id === previous.id,
  );
  assert.equal(persisted.title, previous.title);
  assert.equal(persisted.archivedAt, previous.archivedAt);
  assert.equal(persisted.metadataRevision, previous.metadataRevision);
  assert.equal(persisted.runId, previous.runId);
  assert.equal(persisted.conversationId, previous.conversationId);
  assert.deepEqual(
    activityContent(persisted.activity),
    activityContent(previous.activity),
    'Desktop restart preserves the exact activity event and its saved review.',
  );
  assert.notEqual(
    persisted.activity.observation.instanceId,
    previous.activity.observation.instanceId,
    'A restarted desktop publishes a distinct activity observation instance.',
  );
  const offline = await codexActivity(ctx, base, previous.offline, 'completed');
  assert.equal(offline.turnId, previous.offline.activity.turnId);
  assert.ok(offline.sequence > previous.offline.activity.sequence);
  assert.equal(
    offline.needsAttention,
    false,
    'A successful turn completed while the desktop was stopped requires no action.',
  );
  const offlineRun = (
    await json(
      base,
      `/host/codex/sessions/${previous.offline.id}/runs/${previous.offline.runId}`,
    )
  ).session;
  assert.equal(offlineRun.status, 'running');
  assert.equal(offlineRun.runId, previous.offline.runId);
  await json(
    base,
    `/host/codex/sessions/${previous.offline.id}/runs/${previous.offline.runId}/end`,
    'POST',
  );
  assert.deepEqual(
    (await json(base, '/host/codex/projects')).projects,
    previous.projects,
  );
  const connection = await codexTerminal(ctx, base, previous);
  assert.deepEqual(await codexState(ctx, connection, 'after-restart'), {
    pid: previous.pid,
    value: previous.value,
  });
  assert.equal(await readFile(codex.configPath, 'utf8'), previous.configText);
  shellInput(connection, 'network\r');
  await until(
    () => connection.output.includes(`NETWORK ${codex.networkDigest}`),
    'persistent Codex retains its original environment',
  );
  const { session: fresh } = await json(base, '/host/codex/sessions', 'POST', {
    requestId: randomUUID(),
  });
  const freshConnection = await codexTerminal(ctx, base, fresh);
  shellInput(freshConnection, 'network\r');
  await until(
    () => freshConnection.output.includes(`NETWORK ${networkDigest}`),
    'new Codex receives updated proxy environment from reused tmux server',
    () =>
      JSON.stringify({
        closed: freshConnection.closed,
        error: freshConnection.error,
        output: freshConnection.output.slice(-2000),
      }),
  );
  await json(
    base,
    `/host/codex/sessions/${fresh.id}/runs/${fresh.runId}/end`,
    'POST',
  );
  await until(() => freshConnection.closed, 'new proxy test session ends');
  await json(
    base,
    `/host/codex/sessions/${previous.id}/runs/${previous.runId}/end`,
    'POST',
  );
  await until(() => connection.closed, 'resumed Codex session ends');
  const ended = await json(base, `/host/codex/sessions/${previous.id}`);
  assert.equal(ended.session.status, 'ended');
  const repeated = await json(
    base,
    `/host/codex/sessions/${previous.id}/runs/${previous.runId}/end`,
    'POST',
  );
  assert.equal(repeated.session.status, 'ended');
  const recoveryRequest = {
    requestId: randomUUID(),
    expectedRunId: previous.runId,
  };
  const { session: recovered } = await json(
    base,
    `/host/codex/sessions/${previous.id}/resume`,
    'POST',
    recoveryRequest,
  );
  assert.equal(recovered.id, previous.id);
  assert.notEqual(recovered.runId, previous.runId);
  assert.equal(recovered.conversationId, previous.conversationId);
  assert.equal(recovered.title, previous.title);
  assert.equal(recovered.archivedAt, previous.archivedAt);
  const retried = await json(
    base,
    `/host/codex/sessions/${previous.id}/resume`,
    'POST',
    recoveryRequest,
  );
  assert.equal(retried.session.runId, recovered.runId);
  const restored = await codexTerminal(ctx, base, recovered);
  const recoveredState = await codexState(ctx, restored, 'history-recovered');
  assert.notEqual(recoveredState.pid, previous.pid);
  assert.equal(recoveredState.value, previous.value);
  const staleEnd = await json(
    base,
    `/host/codex/sessions/${previous.id}/runs/${previous.runId}/end`,
    'POST',
  );
  assert.equal(staleEnd.session.runId, previous.runId);
  assert.deepEqual(
    await codexState(ctx, restored, 'old-end-isolated'),
    recoveredState,
  );
  const originalRun = await json(
    base,
    `/host/codex/sessions/${previous.id}/runs/${previous.runId}`,
  );
  assert.equal(originalRun.session.status, 'ended');
  await json(
    base,
    `/host/codex/sessions/${previous.id}/runs/${recovered.runId}/end`,
    'POST',
  );
  await until(() => restored.closed, 'recovered Codex run ends');
}

function shellEncoded(text) {
  return [...Buffer.from(text)]
    .map((byte) => `\\${byte.toString(8).padStart(3, '0')}`)
    .join('');
}

export async function shellMarker(ctx, session, marker) {
  shellInput(session, `printf '${shellEncoded(marker)}\\n'\r`);
  await ctx.until(
    () => session.output.includes(marker),
    `shell output ${marker}`,
    () => JSON.stringify(session.output.slice(-2000)),
  );
}

async function shellDimensions(ctx, session, marker, expected) {
  // Encode the prefix so echoed commands cannot satisfy the assertion. Capture
  // stty output inside printf to keep shell prompt/title escapes out of the value.
  shellInput(session, `printf '${shellEncoded(marker)}%s\\n' "$(stty size)"\r`);
  await ctx.until(
    () => session.output.includes(`${marker}${expected}\r\n`),
    `PTY dimensions ${expected}`,
    () => JSON.stringify(session.output.slice(-2000)),
  );
}

export async function terminalSmoke(ctx, base) {
  const { fetchBounded, json, until } = ctx;
  const codex = ctx.getCodex();
  const info = await json(base, '/terminal/info');
  assert.equal(
    info.supported,
    true,
    `PTY verification blocked: ${info.reason}`,
  );
  assert.ok(info.shell);
  const session = await connectTerminal(ctx, base);
  if (process.platform === 'win32') return session;
  await shellMarker(ctx, session, 'production-pty-ready');
  // Use a known prompt for the interrupt handshake without depending on the
  // user's login-shell theme. exec keeps this session's PTY and process owner.
  const prompt = 'production-shell-ready> ';
  shellInput(
    session,
    `exec env ENV= PS1="$(printf '${shellEncoded(prompt)}')" /bin/sh -i\r`,
  );
  await until(
    () => session.output.includes(prompt),
    'controlled shell prompt',
    () =>
      JSON.stringify({
        closed: session.closed,
        code: session.code,
        error: session.error,
        output: session.output.slice(-2000),
      }),
  );
  await shellDimensions(ctx, session, 'initial-size:', '24 80');
  session.socket.send(JSON.stringify({ resize: [101, 31] }));
  await shellDimensions(ctx, session, 'resized-size:', '31 101');
  shellInput(
    session,
    // The child prints readiness only after the shell has put its job in the
    // foreground; printing from the parent before launching cat races Ctrl+C.
    `/bin/sh -c 'printf "${shellEncoded('cat-ready')}\\n"; cat'\r`,
  );
  await until(
    () => session.output.includes('cat-ready'),
    'foreground job ready',
  );
  const interruptedAt = session.output.length;
  shellInput(session, '\u0003');
  await until(
    () => session.output.slice(interruptedAt).includes(prompt),
    'shell prompt after interrupt',
    () => JSON.stringify(session.output.slice(-2000)),
  );
  await shellMarker(ctx, session, 'production-interrupt-ok');
  session.socket.close();
  await until(() => session.closed, 'disconnected terminal closes');
  if (codex) {
    const projectShell = await connectTerminal(
      ctx,
      base,
      `/api/terminal?cols=80&rows=24&projectPath=${encodeURIComponent(codex.projectPath)}`,
    );
    shellInput(
      projectShell,
      `printf '${shellEncoded('PROJECT_CWD:')}%s\\n' "$PWD"\r`,
    );
    await until(
      () => projectShell.output.includes(`PROJECT_CWD:${codex.projectPath}`),
      'project Terminal starts in the selected directory',
    );
    projectShell.socket.close();
    await until(
      () => projectShell.closed,
      'project Terminal closes independently',
    );
  }
  // All four slots must be reusable after disconnect. A fifth is refused before upgrade.
  const sessions = [];
  for (let index = 0; index < 4; index++)
    sessions.push(await connectTerminal(ctx, base));
  const limited = await fetchBounded(`${base}/api/terminal`, {
    headers: { Origin: base },
  });
  assert.equal(limited.status, 503);
  assert.equal((await limited.json()).code, 'terminal_limit');
  shellInput(sessions[0], 'exit 17\r');
  await until(() => sessions[0].closed, 'natural shell exit');
  assert.equal(sessions[0].code, 1000);
  for (const closed of sessions.slice(1, 3)) {
    closed.socket.close();
    await until(() => closed.closed, 'extra terminal closes');
  }
  // Keep one owned foreground job alive through SIGTERM to exercise manager shutdown.
  shellInput(
    sessions[3],
    `/bin/sh -c 'printf "${shellEncoded('drain-ready')}\\n"; cat'\r`,
  );
  await until(
    () => sessions[3].output.includes('drain-ready'),
    'shutdown foreground job',
  );
  return sessions[3];
}
