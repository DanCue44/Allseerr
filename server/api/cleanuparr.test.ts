import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import CleanuparrAPI, { CleanuparrError, sameServiceUrl } from './cleanuparr';

let bypass = false;
let pascal = false;
let failure = false;
let url = '';
const convert = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(convert);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key[0].toUpperCase() + key.slice(1),
        convert(item),
      ])
    );
  }
  return value;
};
const server = createServer((req, res) => {
  if (failure) {
    res.writeHead(500).end();
    return;
  }
  if (req.url === '/health') {
    res.writeHead(200).end();
    return;
  }
  if (
    req.url !== '/api/auth/status' &&
    !bypass &&
    req.headers['x-api-key'] !== 'test-key'
  ) {
    res.writeHead(401).end();
    return;
  }
  let data: unknown;
  if (req.url === '/api/auth/status')
    data = { setupCompleted: true, authBypassActive: bypass };
  else if (req.url === '/api/status')
    data = { application: { version: '2.11.5.0' } };
  else if (req.url === '/api/configuration/queue_cleaner')
    data = {
      enabled: true,
      cronExpression: 'cron',
      failedImport: {
        maxStrikes: 3,
        ignorePrivate: true,
        deletePrivate: false,
      },
      downloadingMetadataMaxStrikes: 4,
    };
  else if (req.url === '/api/configuration/download_client')
    data = {
      clients: [
        {
          id: 'c',
          enabled: true,
          name: 'client',
          typeName: 'torrent',
          type: 'torrent',
          host: 'http://host',
          username: 'admin',
          password: 'secret',
          apiKey: 'secret',
        },
      ],
    };
  else
    data = {
      failedImportMaxStrikes: 3,
      instances: [
        {
          id: 'i',
          enabled: true,
          name: 'Sonarr',
          url: 'http://sonarr',
          version: 4,
          externalUrl: null,
          apiKey: 'secret',
        },
      ],
    };
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(pascal ? convert(data) : data));
});

describe('Cleanuparr API', () => {
  before(async () => {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No address');
    url = `http://127.0.0.1:${address.port}`;
  });
  after(async () => {
    if (server.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
  });
  for (const casing of [false, true]) {
    it(`maps responses with ${casing ? 'PascalCase' : 'camelCase'} fields`, async () => {
      pascal = casing;
      const api = new CleanuparrAPI({ url: `${url}/`, apiKey: 'test-key' });
      assert.equal(await api.isHealthy(), true);
      assert.deepEqual(await api.getAuthStatus(), {
        setupCompleted: true,
        authBypassActive: false,
      });
      assert.equal(await api.getVersion(), '2.11.5.0');
      const arr = await api.getArrConfig('sonarr');
      assert.equal(arr.failedImportMaxStrikes, 3);
      assert.deepEqual(arr.instances[0], {
        id: 'i',
        enabled: true,
        name: 'Sonarr',
        url: 'http://sonarr',
        version: 4,
        externalUrl: null,
      });
      assert.deepEqual(await api.getQueueCleaner(), {
        enabled: true,
        cronExpression: 'cron',
        failedImportMaxStrikes: 3,
        ignorePrivate: true,
        deletePrivate: false,
        downloadingMetadataMaxStrikes: 4,
      });
      assert.deepEqual(await api.getDownloadClients(), [
        {
          id: 'c',
          enabled: true,
          name: 'client',
          typeName: 'torrent',
          type: 'torrent',
          host: 'http://host',
        },
      ]);
    });
  }
  it('handles unauthorized and bypass access', async () => {
    const api = new CleanuparrAPI({ url, apiKey: 'wrong' });
    await assert.rejects(
      api.getVersion(),
      (error: unknown) =>
        error instanceof CleanuparrError &&
        error.reason === 'unauthorized' &&
        error.status === 401 &&
        !error.message.includes('wrong')
    );
    bypass = true;
    try {
      assert.equal(await new CleanuparrAPI({ url }).getVersion(), '2.11.5.0');
    } finally {
      bypass = false;
    }
  });
  it('handles unexpected responses', async () => {
    failure = true;
    try {
      const api = new CleanuparrAPI({ url });
      assert.equal(await api.isHealthy(), false);
      await assert.rejects(
        api.getVersion(),
        (error: unknown) =>
          error instanceof CleanuparrError &&
          error.reason === 'unexpected' &&
          error.status === 500
      );
    } finally {
      failure = false;
    }
  });
  it('handles a closed port', async () => {
    const closed = createServer();
    await new Promise<void>((resolve, reject) => {
      closed.once('error', reject);
      closed.listen(0, '127.0.0.1', resolve);
    });
    const address = closed.address();
    if (!address || typeof address === 'string') throw new Error('No address');
    await new Promise<void>((resolve, reject) =>
      closed.close((error) => (error ? reject(error) : resolve()))
    );
    const api = new CleanuparrAPI({ url: `http://127.0.0.1:${address.port}` });
    assert.equal(await api.isHealthy(), false);
    await assert.rejects(
      api.getVersion(),
      (error: unknown) =>
        error instanceof CleanuparrError && error.reason === 'unreachable'
    );
  });
  it('compares service URLs', () => {
    assert.equal(
      sameServiceUrl('HTTP://EXAMPLE.COM:80/path/', 'http://example.com/path'),
      true
    );
    assert.equal(
      sameServiceUrl('https://example.com:443/', 'https://EXAMPLE.com'),
      true
    );
    assert.equal(
      sameServiceUrl('http://example.com', 'https://example.com'),
      false
    );
    assert.equal(
      sameServiceUrl('http://example.com:81', 'http://example.com'),
      false
    );
    assert.equal(
      sameServiceUrl('http://example.com/a', 'http://example.com/b'),
      false
    );
    assert.equal(sameServiceUrl('invalid', 'http://example.com'), false);
  });
});
