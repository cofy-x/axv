import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';

export async function remoteDisabledSmoke(ctx, base) {
  const { dir, getCodex, invoke, fetchBounded, json } = ctx;
  const runtime = await json(base, '/runtime');
  const status = await json(base, '/remote/status');
  assert.deepEqual(status, {
    instanceId: runtime.instanceId,
    enabled: false,
    supported: process.platform === 'darwin' || process.platform === 'linux',
    hostname: 'axv',
    state: 'disabled',
  });
  const home = getCodex()?.env.AXV_HOME || join(dir, 'axv-home');
  const inspected = await invoke(['remote', 'status', '--json'], {
    AXV_HOME: home,
  });
  assert.equal(inspected.code, 0, inspected.stderr);
  assert.equal(inspected.stderr, '');
  assert.deepEqual(JSON.parse(inspected.stdout), status);
  await assert.rejects(access(join(home, 'tailscale')), { code: 'ENOENT' });
  const summary = await json(base, '/connection');
  assert.equal(summary.local, true);
  assert.equal(summary.remote.enabled, false);
  assert.equal(summary.remote.supported, status.supported);
  assert.equal(summary.remote.state, 'disabled');
  assert.equal('host' in summary, false);
  assert.equal(JSON.stringify(summary).includes('authUrl'), false);
  assert.equal(JSON.stringify(summary).includes('ownerUserId'), false);
  const foreignSummary = await fetchBounded(`${base}/api/connection`, {
    headers: { Origin: 'https://outside.invalid' },
  });
  assert.equal(foreignSummary.status, 403);
  const foreign = await fetchBounded(`${base}/api/remote/status`, {
    headers: { Origin: 'https://outside.invalid' },
  });
  assert.equal(foreign.status, 403);
  assert.equal((await foreign.json()).code, 'remote_local_only');

  // Keep every smoke mutation disabled: acceptance must not enroll a real node.
  for (const origin of [undefined, 'https://outside.invalid']) {
    const rejected = await fetchBounded(`${base}/api/remote`, {
      method: 'PUT',
      headers: {
        ...(origin ? { Origin: origin } : {}),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(rejected.status, 403);
    assert.equal((await rejected.json()).code, 'remote_local_only');
  }
  for (const body of [
    '{}',
    'null',
    '[]',
    '{"enabled":"false"}',
    '{"enabled":false,"unknown":true}',
    '{"enabled":false',
  ]) {
    const rejected = await fetchBounded(`${base}/api/remote`, {
      method: 'PUT',
      headers: { Origin: base, 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(rejected.status, 400, body);
  }
  const disabled = await json(base, '/remote', 'PUT', { enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.state, 'disabled');
  assert.deepEqual(await json(base, '/remote/status'), status);
  await assert.rejects(access(join(home, 'tailscale')), { code: 'ENOENT' });
}

export async function cloudflareDisabledSmoke(ctx, base) {
  const { dir, getCodex, invoke, fetchBounded, json } = ctx;
  const runtime = await json(base, '/runtime');
  const status = await json(base, '/cloudflare/status');
  assert.deepEqual(status, {
    instanceId: runtime.instanceId,
    enabled: false,
    configured: false,
    state: 'disabled',
    listen: '127.0.0.1:3002',
  });
  const home = getCodex()?.env.AXV_HOME || join(dir, 'axv-home');
  const inspected = await invoke(['remote', 'cloudflare', 'status', '--json'], {
    AXV_HOME: home,
  });
  assert.equal(inspected.code, 0, inspected.stderr);
  assert.deepEqual(JSON.parse(inspected.stdout), status);
  const summary = await json(base, '/connection');
  assert.equal(summary.cloudflare.enabled, false);
  assert.equal(summary.cloudflare.configured, false);
  assert.equal(summary.cloudflare.state, 'disabled');
  for (const field of [
    'listen',
    'error',
    'issuer',
    'audience',
    'owner_subject',
  ])
    assert.equal(field in summary.cloudflare, false);
  const config = await json(base, '/cloudflare/config');
  assert.equal(config.instanceId, runtime.instanceId);
  assert.equal(config.account.hasToken, false);
  assert.equal(config.account.configured, false);
  assert.equal('token' in config.account, false);
  assert.equal('apiToken' in config.account, false);
  assert.deepEqual(await json(base, '/cloudflare/capabilities'), {
    configure: true,
    publish: true,
    health: true,
    traffic: true,
  });
  assert.equal((await json(base, '/cloudflare/health')).state, 'unconfigured');
  assert.equal(
    (await json(base, '/cloudflare/traffic?hours=24')).supported,
    false,
  );
  const publications = await json(base, '/cloudflare-publications');
  assert.equal(publications.supported, false);
  assert.match(publications.reason, /Cloudflare|publishing|account/i);
  assert.deepEqual(publications.publications, []);
  for (const command of ['config', 'check', 'publications']) {
    const result = await invoke(['remote', 'cloudflare', command], {
      AXV_HOME: home,
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(typeof JSON.parse(result.stdout), 'object');
  }
  await assert.rejects(access(join(home, 'cloudflare')), { code: 'ENOENT' });
  for (const path of ['/cloudflare', '/cloudflare/status']) {
    const rejected = await fetchBounded(`${base}/api${path}`, {
      method: path === '/cloudflare' ? 'PUT' : 'GET',
      headers: {
        Origin: 'https://outside.invalid',
        'Content-Type': 'application/json',
      },
      body: path === '/cloudflare' ? '{"enabled":false}' : undefined,
    });
    assert.equal(rejected.status, 403);
    assert.equal((await rejected.json()).code, 'cloudflare_local_only');
  }
  for (const body of [
    '{}',
    'null',
    '{"enabled":"false"}',
    '{"enabled":false,"issuer":"https://outside.invalid"}',
    '{"enabled":false} {}',
  ]) {
    const rejected = await fetchBounded(`${base}/api/cloudflare`, {
      method: 'PUT',
      headers: { Origin: base, 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(rejected.status, 400, body);
  }
  const disabled = await json(base, '/cloudflare', 'PUT', { enabled: false });
  assert.equal(disabled.state, 'disabled');
  assert.deepEqual(await json(base, '/cloudflare/status'), status);
}
