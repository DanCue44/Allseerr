import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';

import {
  appNameFromLoginPage,
  probeOrigin,
  probeServarrWithKey,
  urlBaseFromRedirect,
} from '@server/lib/stack/probe';
import {
  startFakeArr,
  startFakeCleanuparr,
  startFakeNzbget,
  startFakeSabnzbd,
} from '@server/test/fakeStack';

/** Runs `work` with a stand-in and closes it afterwards, pass or fail */
const using = async <T extends { close(): Promise<void> }>(
  starting: Promise<T>,
  work: (app: T) => Promise<void>
): Promise<void> => {
  const app = await starting;
  try {
    await work(app);
  } finally {
    await app.close();
  }
};

/** A plain web server that is none of the apps */
const startOther = async (
  handle: (path: string) => { status: number; location?: string; body?: string }
) => {
  const server = createServer((req, res) => {
    const reply = handle(req.url ?? '/');
    res.statusCode = reply.status;
    if (reply.location) {
      res.setHeader('Location', reply.location);
    }
    res.end(reply.body ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

describe('probeOrigin', () => {
  it('names a Servarr app and takes the key it hands to local callers', async () => {
    await using(
      startFakeArr({
        app: 'Sonarr',
        apiVersion: 'v3',
        apiKey: 'sonarr-key-1234',
        version: '4.0.17.2952',
        instanceName: 'Sonarr HD',
      }),
      async (sonarr) => {
        const found = await probeOrigin(sonarr.url);

        assert.deepStrictEqual(found, {
          kind: 'sonarr',
          family: 'servarr',
          label: 'Sonarr',
          url: sonarr.url,
          urlBase: '',
          apiVersion: 'v3',
          version: '4.0.17.2952',
          instanceName: 'Sonarr HD',
          access: 'key_found',
          apiKey: 'sonarr-key-1234',
        });
      }
    );
  });

  it('leaves the key alone when told to', async () => {
    await using(
      startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'left-alone' }),
      async (sonarr) => {
        const found = await probeOrigin(sonarr.url, { readKeys: false });

        assert.strictEqual(found?.kind, 'sonarr');
        assert.strictEqual(found?.apiVersion, 'v3');
        assert.strictEqual(found?.access, 'key_needed');
        assert.strictEqual(found?.apiKey, undefined);
        assert.deepStrictEqual(
          sonarr.calls.map((call) => call.path),
          ['/ping', '/login']
        );
      }
    );
  });

  it('gives up on an answer that is far too large', async () => {
    let asked = 0;
    await using(
      startOther(() => {
        asked++;
        return { status: 200, body: 'x'.repeat(600 * 1024) };
      }),
      async (other) => {
        assert.strictEqual(await probeOrigin(other.url), null);
        // Dropped at the first answer, not read and asked again
        assert.strictEqual(asked, 1);
      }
    );
  });

  it('names the app from its login page when it wants a login', async () => {
    await using(
      startFakeArr({
        app: 'Radarr',
        apiVersion: 'v3',
        apiKey: 'radarr-key',
        auth: 'required',
      }),
      async (radarr) => {
        const found = await probeOrigin(radarr.url);

        assert.strictEqual(found?.kind, 'radarr');
        assert.strictEqual(found?.access, 'key_needed');
        assert.strictEqual(found?.apiKey, undefined);
        // Nothing behind the login was asked for
        assert.ok(
          radarr.calls.every((call) => !call.path.startsWith('/api/')),
          'no API call without a key'
        );
      }
    );
  });

  it('finds the URL base from the redirect of /ping', async () => {
    await using(
      startFakeArr({
        app: 'Sonarr',
        apiVersion: 'v3',
        apiKey: 'based-key',
        urlBase: '/sonarr',
      }),
      async (sonarr) => {
        const found = await probeOrigin(sonarr.url);

        assert.strictEqual(found?.url, `${sonarr.url}/sonarr`);
        assert.strictEqual(found?.urlBase, '/sonarr');
        assert.strictEqual(found?.apiVersion, 'v3');
        assert.strictEqual(found?.access, 'key_found');
      }
    );
  });

  it('tells the book servers and the v1 apps apart', async () => {
    for (const [app, kind] of [
      ['Talearr', 'talearr'],
      ['Chaptarr', 'chaptarr'],
      ['Readarr', 'readarr'],
      ['Lidarr', 'lidarr'],
      ['Prowlarr', 'prowlarr'],
    ] as const) {
      await using(
        startFakeArr({ app, apiVersion: 'v1', apiKey: `${kind}-key` }),
        async (arr) => {
          const found = await probeOrigin(arr.url);

          assert.strictEqual(found?.kind, kind);
          assert.strictEqual(found?.apiVersion, 'v1');
          assert.strictEqual(found?.apiKey, `${kind}-key`);
        }
      );
    }
  });

  it('knows Talearr, which gives Chaptarr as its app name', async () => {
    await using(
      startFakeArr({
        app: 'Talearr',
        apiVersion: 'v1',
        apiKey: 'talearr-key',
        version: '0.9.965.0',
        instanceName: 'Talearr books',
      }),
      async (talearr) => {
        const found = await probeOrigin(talearr.url);
        const withKey = await probeServarrWithKey(talearr.url, 'talearr-key');

        for (const app of [found, withKey]) {
          assert.strictEqual(app?.kind, 'talearr');
          assert.strictEqual(app?.label, 'Talearr');
          assert.strictEqual(app?.instanceName, 'Talearr books');
          // Its own version, not the one of the Chaptarr it is based on
          assert.strictEqual(app?.version, '0.18.93');
        }
      }
    );
  });

  it('knows NZBGet by its Server header, without a login', async () => {
    await using(
      startFakeNzbget({ username: 'nzbget', password: 'secret' }),
      async (nzbget) => {
        const found = await probeOrigin(nzbget.url);

        assert.strictEqual(found?.kind, 'nzbget');
        assert.strictEqual(found?.version, '26.3');
        assert.strictEqual(found?.access, 'login_needed');
        // One request was enough, and no login was tried
        assert.strictEqual(nzbget.calls.length, 1);
      }
    );
  });

  it('knows SABnzbd by its version answer', async () => {
    await using(startFakeSabnzbd({ version: '4.5.1' }), async (sabnzbd) => {
      const found = await probeOrigin(sabnzbd.url);

      assert.strictEqual(found?.kind, 'sabnzbd');
      assert.strictEqual(found?.version, '4.5.1');
      assert.strictEqual(found?.access, 'key_needed');
    });
  });

  it('knows Cleanuparr, and whether it trusts the local network', async () => {
    await using(
      startFakeCleanuparr({ apiKey: 'clean-key' }),
      async (cleanuparr) => {
        const found = await probeOrigin(cleanuparr.url);

        assert.strictEqual(found?.kind, 'cleanuparr');
        assert.strictEqual(found?.access, 'key_needed');

        cleanuparr.options.bypass = true;
        assert.strictEqual((await probeOrigin(cleanuparr.url))?.access, 'open');
      }
    );
  });

  it('answers nothing for a closed port or another web server', async () => {
    const closed = await startOther(() => ({ status: 404 }));
    await closed.close();
    assert.strictEqual(await probeOrigin(closed.url), null);

    await using(
      startOther(() => ({ status: 200, body: '<html>Router</html>' })),
      async (other) => {
        assert.strictEqual(await probeOrigin(other.url), null);
      }
    );
  });

  it('does not follow a redirect to another address', async () => {
    await using(
      startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'elsewhere' }),
      async (sonarr) => {
        await using(
          startOther(() => ({
            status: 307,
            location: `${sonarr.url}/ping`,
          })),
          async (redirector) => {
            assert.strictEqual(await probeOrigin(redirector.url), null);
            assert.strictEqual(sonarr.calls.length, 0);
          }
        );
      }
    );
  });

  it('uses a typed path for an app that only answers under it', async () => {
    await using(
      startFakeArr({
        app: 'Radarr',
        apiVersion: 'v3',
        apiKey: 'proxied-key',
        urlBase: '/movies',
      }),
      async (radarr) => {
        const found = await probeOrigin(radarr.url, { basePath: '/movies' });

        assert.strictEqual(found?.kind, 'radarr');
        assert.strictEqual(found?.url, `${radarr.url}/movies`);
        // Straight to the path that was typed
        assert.strictEqual(radarr.calls[0].path, '/movies/ping');
      }
    );
  });
});

describe('probeServarrWithKey', () => {
  it('accepts a right key and refuses a wrong one', async () => {
    await using(
      startFakeArr({
        app: 'Lidarr',
        apiVersion: 'v1',
        apiKey: 'lidarr-key',
        auth: 'required',
        version: '2.9.6.4552',
      }),
      async (lidarr) => {
        assert.deepStrictEqual(
          await probeServarrWithKey(lidarr.url, 'lidarr-key'),
          {
            kind: 'lidarr',
            label: 'Lidarr',
            apiVersion: 'v1',
            version: '2.9.6.4552',
            instanceName: 'Lidarr',
          }
        );
        assert.strictEqual(
          await probeServarrWithKey(lidarr.url, 'wrong'),
          null
        );
      }
    );
  });
});

describe('probe helpers', () => {
  it('reads the URL base out of a redirect on the same address only', () => {
    const origin = 'http://sonarr:8989';

    assert.strictEqual(urlBaseFromRedirect(origin, '/sonarr/ping'), '/sonarr');
    assert.strictEqual(
      urlBaseFromRedirect(origin, 'http://sonarr:8989/tv/sonarr/ping'),
      '/tv/sonarr'
    );
    assert.strictEqual(
      urlBaseFromRedirect(origin, 'http://elsewhere:8989/sonarr/ping'),
      undefined
    );
    assert.strictEqual(urlBaseFromRedirect(origin, '/ping'), undefined);
    assert.strictEqual(urlBaseFromRedirect(origin, '/login'), undefined);
    assert.strictEqual(urlBaseFromRedirect(origin, undefined), undefined);
  });

  it('reads the app name out of a login page title', () => {
    assert.strictEqual(
      appNameFromLoginPage('<html><head><title>Login - Sonarr</title></head>'),
      'Sonarr'
    );
    assert.strictEqual(
      appNameFromLoginPage('<title>Welcome</title>'),
      undefined
    );
    assert.strictEqual(appNameFromLoginPage(undefined), undefined);
  });
});
