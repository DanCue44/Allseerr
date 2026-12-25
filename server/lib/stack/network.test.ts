import {
  buildOrigin,
  isLocalAddress,
  mapLimit,
  parseAddress,
  parseDefaultGateway,
  resolveLocalHost,
} from '@server/lib/stack/network';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('network helpers', () => {
  it('classifies local addresses and boundaries', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.0',
      '10.255.255.255',
      '172.16.0.0',
      '172.31.255.255',
      '192.168.0.0',
      '192.168.255.255',
      '169.254.0.1',
      '100.64.0.0',
      '100.127.255.255',
      '::1',
      'fc00::1',
      'fdff::1',
      'fe80::1',
      'febf::1',
      '::ffff:192.168.1.1',
    ])
      assert.equal(isLocalAddress(ip), true, ip);
    for (const ip of [
      '172.15.255.255',
      '172.32.0.0',
      '100.63.255.255',
      '100.128.0.0',
      '8.8.8.8',
      '1.1.1.1',
      '::ffff:8.8.8.8',
      '2001:4860:4860::8888',
      'not an address',
    ])
      assert.equal(isLocalAddress(ip), false, ip);
  });
  it('resolves only wholly local names', async () => {
    assert.deepEqual(
      await resolveLocalHost('local', async () => ['10.0.0.1', '::1']),
      ['10.0.0.1', '::1']
    );
    assert.deepEqual(
      await resolveLocalHost('mixed', async () => ['10.0.0.1', '8.8.8.8']),
      []
    );
    assert.deepEqual(await resolveLocalHost('missing', async () => []), []);
  });
  it('parses addresses and rejects invalid input', () => {
    const cases = [
      ['sonarr:8989', 'http', 'sonarr', 8989, ''],
      ['192.168.1.5', 'http', '192.168.1.5', undefined, ''],
      [
        'http://192.168.1.5:8989/sonarr/',
        'http',
        '192.168.1.5',
        8989,
        '/sonarr',
      ],
      ['https://sonarr.example.com', 'https', 'sonarr.example.com', 443, ''],
      ['http://nas', 'http', 'nas', 80, ''],
      ['[::1]:8989', 'http', '::1', 8989, ''],
    ] as const;
    for (const [input, protocol, host, port, basePath] of cases)
      assert.deepEqual(parseAddress(input), { protocol, host, port, basePath });
    for (const input of [
      '',
      'bad host',
      'ftp://host',
      'http://user:password@host',
    ])
      assert.equal(parseAddress(input), null);
  });
  it('builds origins and reads route tables', () => {
    assert.equal(buildOrigin('http', 'sonarr', 8989), 'http://sonarr:8989');
    assert.equal(buildOrigin('https', '::1', 443), 'https://[::1]:443');
    const header = 'Iface Destination Gateway Flags RefCnt Use Metric Mask';
    assert.equal(
      parseDefaultGateway(
        `${header}\neth0 00000000 010011AC 0003 0 0 0 00000000\neth0 000011AC 00000000 0001 0 0 0 0000FFFF`
      ),
      '172.17.0.1'
    );
    assert.equal(
      parseDefaultGateway(
        `${header}\neth0 000011AC 00000000 0001 0 0 0 0000FFFF`
      ),
      undefined
    );
    assert.equal(parseDefaultGateway(''), undefined);
  });
  it('limits concurrency and preserves order', async () => {
    let active = 0;
    let peak = 0;
    const result = await mapLimit([3, 2, 1, 0], 2, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, n * 5));
      active--;
      return n * 2;
    });
    assert.deepEqual(result, [6, 4, 2, 0]);
    assert.equal(peak, 2);
    assert.deepEqual(await mapLimit([], 2, async (n) => n), []);
  });
});
