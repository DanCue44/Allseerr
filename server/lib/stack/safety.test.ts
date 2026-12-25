import assert from 'node:assert/strict';
import type { IncomingHttpHeaders, Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isIP } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';

import CleanuparrAPI, { CleanuparrError } from '@server/api/cleanuparr';
import NzbgetAPI, { NzbgetError } from '@server/api/nzbget';
import { getSettings } from '@server/lib/settings';
import { clearDiscoverySessions } from '@server/lib/stack/discovery';
import { ArrReadError, inspectArr } from '@server/lib/stack/inspect';
import { probeOrigin } from '@server/lib/stack/probe';
import { createStackRoutes } from '@server/routes/settings/stack';
import { startFakeArr } from '@server/test/fakeStack';
import express from 'express';
import request from 'supertest';

const servers: Server[] = [];

/** A small server that is closed after the test */
const serve = async (
  handle: (
    path: string,
    headers: IncomingHttpHeaders
  ) => { status: number; headers?: Record<string, string>; body?: string }
): Promise<{ url: string; port: number }> => {
  const server = createServer((req, res) => {
    req.resume();
    const reply = handle(req.url ?? '/', req.headers);
    res.writeHead(reply.status, reply.headers);
    res.end(reply.body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, port };
};

describe('stack safety', () => {
  beforeEach(() => {
    const settings = getSettings();
    settings.radarr = [];
    settings.sonarr = [];
    settings.lidarr = [];
    settings.chaptarr = [];
    clearDiscoverySessions();
  });

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          })
      )
    );
  });

  it('does not carry the NZBGet login along a redirect', async () => {
    const seen: IncomingHttpHeaders[] = [];
    const elsewhere = await serve((_path, headers) => {
      seen.push(headers);
      return { status: 200, body: '{"result":"26.3"}' };
    });
    const nzbget = await serve(() => ({
      status: 307,
      headers: { Location: `${elsewhere.url}/jsonrpc` },
    }));

    await assert.rejects(
      new NzbgetAPI({
        url: nzbget.url,
        username: 'nzbget',
        password: 'secret',
      }).getVersion(),
      (error: unknown) =>
        error instanceof NzbgetError && error.reason === 'not_nzbget'
    );
    assert.deepStrictEqual(seen, []);
  });

  it('does not carry the Cleanuparr key along a redirect', async () => {
    const seen: IncomingHttpHeaders[] = [];
    const elsewhere = await serve((_path, headers) => {
      seen.push(headers);
      return { status: 200, body: '{"enabled":true}' };
    });
    const cleanuparr = await serve(() => ({
      status: 302,
      headers: { Location: `${elsewhere.url}/api/configuration/queue_cleaner` },
    }));

    await assert.rejects(
      new CleanuparrAPI({
        url: cleanuparr.url,
        apiKey: 'clean-key',
      }).getQueueCleaner(),
      (error: unknown) =>
        error instanceof CleanuparrError && error.reason === 'unexpected'
    );
    assert.deepStrictEqual(seen, []);
  });

  it('does not take a sign-in page for an arr', async () => {
    // A reverse proxy that answers every path with its own page
    const portal = await serve(() => ({
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: '<html><title>Sign in</title></html>',
    }));

    await assert.rejects(
      inspectArr({
        kind: 'sonarr',
        apiVersion: 'v3',
        url: portal.url,
        apiKey: 'key',
      }),
      (error: unknown) =>
        error instanceof ArrReadError && error.reason === 'unexpected'
    );
  });

  it('connects to the pinned address and to no other', async () => {
    const sonarr = await startFakeArr({
      app: 'Sonarr',
      apiVersion: 'v3',
      apiKey: 'sonarr-key',
    });
    try {
      const origin = `http://localhost:${new URL(sonarr.url).port}`;

      const pinned = await probeOrigin(origin, { addresses: ['127.0.0.1'] });
      assert.strictEqual(pinned?.kind, 'sonarr');
      assert.deepStrictEqual(pinned?.addresses, ['127.0.0.1']);

      // The stand-in listens on 127.0.0.1 only. Pinned to ::1 the same name
      // is not reached, although the system would also try 127.0.0.1.
      const calls = sonarr.calls.length;
      assert.strictEqual(
        await probeOrigin(origin, { addresses: ['::1'] }),
        null
      );
      assert.strictEqual(sonarr.calls.length, calls);
    } finally {
      await sonarr.close();
    }
  });

  it('runs one search at a time', async () => {
    let running = 0;
    let overlapped = false;
    const app = express();
    app.use(express.json());
    app.use(
      '/stack',
      createStackRoutes({
        discovery: {
          catalog: [],
          lookup: async (host) => (isIP(host) ? [host] : []),
          docker: null,
          // Asked once at the start of every search
          gateway: async () => {
            running += 1;
            overlapped = overlapped || running > 1;
            await new Promise((resolve) => setTimeout(resolve, 60));
            running -= 1;
            return undefined;
          },
        },
      })
    );

    const answers = await Promise.all([
      request(app).post('/stack/discover').send({}),
      request(app).post('/stack/discover').send({}),
      request(app).post('/stack/discover').send({}),
    ]);

    assert.deepStrictEqual(
      answers.map((answer) => answer.status),
      [200, 200, 200]
    );
    assert.strictEqual(overlapped, false);
  });
});
