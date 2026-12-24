import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import NzbgetAPI, {
  NzbgetError,
  categoryExtensionLists,
  compareVersions,
  optionValue,
  splitExtensionList,
} from './nzbget';

describe('NZBGet', () => {
  let server: Server;
  let url: string;
  let legacy = false;
  let html = false;
  const options = [
    { Name: 'Category1.Name', Value: 'Movies' },
    { Name: 'Category1.Extensions', Value: 'a.py; b.py' },
  ];
  const extensions = [{ Entry: 'main.py', Name: 'Main', PostScript: true }];
  before(async () => {
    server = createServer((req, res) => {
      res.setHeader('Server', 'nzbget-26.3');
      if (
        req.headers.authorization !==
        `Basic ${Buffer.from('nzbget:secret').toString('base64')}`
      ) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="NZBGet"' });
        res.end();
        return;
      }
      if (html) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html></html>');
        return;
      }
      let data = '';
      req.on('data', (chunk: Buffer) => {
        data += chunk.toString();
      });
      req.on('end', () => {
        const body = JSON.parse(data) as {
          method: string;
          params: (string | boolean)[];
        };
        assert.equal(req.url, '/jsonrpc');
        let result: unknown;
        switch (body.method) {
          case 'version':
            result = '26.3';
            break;
          case 'config':
          case 'loadconfig':
            result = options;
            break;
          case 'loadextensions':
            assert.deepEqual(body.params, [false]);
            result = extensions;
            break;
          case 'testextension':
            result = body.params[0] === 'main.py';
            break;
        }
        const error =
          (body.method === 'loadextensions' && legacy) ||
          (body.method === 'testextension' && !result);
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify(
            error
              ? {
                  version: '1.1',
                  error: {
                    name: 'JSONRPCError',
                    code: 42,
                    message: 'Cannot run',
                  },
                }
              : { version: '1.1', result }
          )
        );
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No address');
    url = `http://127.0.0.1:${address.port}`;
  });
  after(async () => {
    if (server?.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
  });
  const client = () =>
    new NzbgetAPI({ url: `${url}/`, username: 'nzbget', password: 'secret' });
  it('returns all method results', async () => {
    assert.equal(await client().getVersion(), '26.3');
    assert.deepEqual(await client().getConfig(), options);
    assert.deepEqual(await client().loadConfig(), options);
    assert.deepEqual(await client().loadExtensions(), extensions);
    assert.equal(await client().testExtension('main.py'), true);
    assert.equal(await client().testExtension('missing.py'), false);
  });
  it('reports RPC errors', async () => {
    legacy = true;
    try {
      await assert.rejects(
        client().loadExtensions(),
        (error: unknown) =>
          error instanceof NzbgetError &&
          error.reason === 'rpc' &&
          error.code === 42 &&
          error.message === 'Cannot run'
      );
    } finally {
      legacy = false;
    }
  });
  it('reports unauthorized', async () => {
    await assert.rejects(
      new NzbgetAPI({
        url,
        username: 'nzbget',
        password: 'wrong',
      }).getVersion(),
      (error: unknown) =>
        error instanceof NzbgetError && error.reason === 'unauthorized'
    );
  });
  it('reports unreachable', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) =>
      closed.listen(0, '127.0.0.1', resolve)
    );
    const address = closed.address();
    if (!address || typeof address === 'string') throw new Error('No address');
    await new Promise<void>((resolve, reject) =>
      closed.close((err) => (err ? reject(err) : resolve()))
    );
    await assert.rejects(
      new NzbgetAPI({
        url: `http://127.0.0.1:${address.port}`,
        username: 'nzbget',
        password: 'secret',
      }).getVersion(),
      (error: unknown) =>
        error instanceof NzbgetError && error.reason === 'unreachable'
    );
  });
  it('rejects HTML', async () => {
    html = true;
    try {
      await assert.rejects(
        client().getVersion(),
        (error: unknown) =>
          error instanceof NzbgetError && error.reason === 'not_nzbget'
      );
    } finally {
      html = false;
    }
  });
  it('handles option helpers', () => {
    assert.equal(optionValue(options, 'category1.name'), 'Movies');
    assert.equal(optionValue(options, 'missing'), undefined);
    assert.deepEqual(splitExtensionList(' a, ; b;;c, '), ['a', 'b', 'c']);
    assert.deepEqual(splitExtensionList(undefined), []);
    assert.deepEqual(splitExtensionList(' ; '), []);
    assert.deepEqual(
      categoryExtensionLists([
        { Name: 'Category10.Name', Value: 'Ten' },
        ...options,
        { Name: 'category2.name', Value: '' },
      ]),
      [
        { category: 'Category1', name: 'Movies', extensions: ['a.py', 'b.py'] },
        { category: 'Category2', name: '', extensions: [] },
        { category: 'Category10', name: 'Ten', extensions: [] },
      ]
    );
    assert.deepEqual(categoryExtensionLists([]), []);
  });
  it('compares versions numerically', () => {
    assert.ok(compareVersions('23.0', '9.1') > 0);
    assert.ok(compareVersions('1.2', '1.10') < 0);
    assert.equal(compareVersions('24.5-testing', '24.5'), 0);
    assert.equal(compareVersions('1', '1.0.0'), 0);
  });
});
