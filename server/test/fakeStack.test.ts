import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  startFakeArr,
  startFakeCleanuparr,
  startFakeNzbget,
  startFakeSabnzbd,
} from './fakeStack';

test('media stack stand-ins', async () => {
  const arr = await startFakeArr({
    app: 'Sonarr',
    apiVersion: 'v3',
    apiKey: 'key',
    urlBase: '/sonarr',
    downloadClients: [
      {
        id: 1,
        name: 'client',
        enable: true,
        protocol: 'torrent',
        implementation: 'x',
        removeFailedDownloads: false,
        removeCompletedDownloads: false,
        fields: [{ name: 'Password', value: 'secret' }],
      },
    ],
  });
  try {
    const redirect = await fetch(`${arr.url}/ping?a=1`, { redirect: 'manual' });
    assert.equal(redirect.status, 307);
    assert.equal(redirect.headers.get('location'), '/sonarr/ping?a=1');
    assert.deepEqual(await (await fetch(`${arr.url}/sonarr/ping`)).json(), {
      status: 'OK',
    });
    assert.match(
      await (await fetch(`${arr.url}/sonarr/login`)).text(),
      /Login - Sonarr/
    );
    for (const auth of ['none', 'localBypass', 'required'] as const) {
      arr.options.auth = auth;
      const r = await fetch(`${arr.url}/sonarr/initialize.json`);
      assert.equal(r.status, auth === 'required' ? 401 : 200);
    }
    const path = `${arr.url}/sonarr/api/v3/downloadclient`;
    assert.equal((await fetch(path)).status, 401);
    const clients = await (
      await fetch(path, { headers: { 'X-Api-Key': 'key' } })
    ).json();
    assert.equal(clients[0].fields[0].value, '********');
    assert.equal((await fetch(`${path}?apikey=key`)).status, 200);
  } finally {
    await arr.close();
  }
  const nzb = await startFakeNzbget({ username: 'user', password: 'pass' });
  try {
    const wrong = await fetch(`${nzb.url}/jsonrpc`);
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get('server'), 'nzbget-26.3');
    const right = await fetch(`${nzb.url}/jsonrpc`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from('user:pass').toString('base64')}`,
      },
      body: JSON.stringify({ method: 'version', params: [] }),
    });
    assert.deepEqual(await right.json(), { version: '1.1', result: '26.3' });
  } finally {
    await nzb.close();
  }
  const sab = await startFakeSabnzbd();
  try {
    assert.deepEqual(
      await (await fetch(`${sab.url}/api?mode=version`)).json(),
      { version: '4.5.1' }
    );
  } finally {
    await sab.close();
  }
  const cleanup = await startFakeCleanuparr({ apiKey: 'key' });
  try {
    const url = `${cleanup.url}/api/status`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal(
      (await fetch(url, { headers: { 'X-Api-Key': 'key' } })).status,
      200
    );
    cleanup.options.bypass = true;
    assert.equal((await fetch(url)).status, 200);
  } finally {
    await cleanup.close();
  }
});
