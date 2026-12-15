import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { answerH2cUpgrades } from '@server/utils/h2cUpgrade';
import express from 'express';
import type { Server } from 'http';
import http from 'http';
import type { AddressInfo } from 'net';

const send = (
  port: number,
  path: string,
  method: string,
  body?: string
): Promise<{ status: number; text: string }> =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        port,
        path,
        method,
        headers: {
          Connection: 'Upgrade, HTTP2-Settings',
          Upgrade: 'h2c',
          'HTTP2-Settings': 'AAMAAABkAARAAAAAAAIAAAAA',
          ...(body
            ? {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(body),
              }
            : {}),
        },
        timeout: 3000,
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      }
    );
    req.on('upgrade', () => reject(new Error('switched protocols')));
    req.on('timeout', () => req.destroy(new Error('no answer')));
    req.on('error', reject);
    req.end(body);
  });

describe('h2c upgrade requests', () => {
  let server: Server;
  let port: number;

  before(async () => {
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.get('/oidc/.well-known/openid-configuration', (_req, res) => {
      res.json({ issuer: 'test' });
    });
    app.post('/oidc/token', (req, res) => {
      res.json({ got: req.body });
    });
    server = app.listen(0);
    answerH2cUpgrades(server, app);
    await new Promise((resolve) => server.once('listening', resolve));
    port = (server.address() as AddressInfo).port;
  });

  after(() => server.close());

  it('answers a sign in request as plain HTTP/1.1', async () => {
    const res = await send(
      port,
      '/oidc/.well-known/openid-configuration',
      'GET'
    );
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(res.text), { issuer: 'test' });
  });

  it('passes the body of a token request on', async () => {
    const res = await send(port, '/oidc/token', 'POST', 'code=abc&a=1');
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(res.text), {
      got: { code: 'abc', a: '1' },
    });
  });
});
