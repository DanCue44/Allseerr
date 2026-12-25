import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { beforeEach, describe, it, mock } from 'node:test';

import type { StackChange } from '@server/lib/stack/changes';
import {
  STACK_CHANGES_PATH,
  clearStackChanges,
  dropStackChange,
  forgetLogins,
  getStackChange,
  listStackChanges,
  recallLogins,
  recordStackChange,
  reloadStackChanges,
  rememberLogins,
  toPublicChange,
  updateStackChange,
} from '@server/lib/stack/changes';

const draft = (
  name = 'Sonarr'
): Omit<StackChange, 'id' | 'state' | 'createdAt'> => ({
  kind: 'nobookendsDirectory',
  app: { kind: 'sonarr', name, url: 'http://sonarr:8989' },
  values: [{ key: 'listed', before: false, after: true }],
  undo: { type: 'directory' },
});
const onDisk = (): StackChange[] =>
  JSON.parse(readFileSync(STACK_CHANGES_PATH, 'utf-8'));

describe('the record of stack changes', () => {
  beforeEach(clearStackChanges);

  it('is on disk before the change is made, and there after a restart', async () => {
    const change = await recordStackChange(draft());

    assert.strictEqual(change.state, 'pending');
    assert.deepStrictEqual(onDisk(), [change]);

    await updateStackChange(change.id, { state: 'applied' });
    reloadStackChanges();

    const kept = await getStackChange(change.id);
    assert.strictEqual(kept?.state, 'applied');
    assert.deepStrictEqual(kept?.undo, { type: 'directory' });
  });

  it('lists the newest first and drops one that was never made', async () => {
    const first = await recordStackChange(draft('One'));
    const second = await recordStackChange(draft('Two'));
    const third = await recordStackChange(draft('Three'));

    await dropStackChange(second.id);

    assert.deepStrictEqual(
      (await listStackChanges()).map((change) => change.id),
      [third.id, first.id]
    );
    assert.strictEqual(onDisk().length, 2);
  });

  it('never drops a change that can still be undone', async () => {
    const kept = await recordStackChange(draft('Still on'));
    for (let index = 0; index < 205; index++) {
      const change = await recordStackChange(draft(`Number ${index}`));
      await updateStackChange(change.id, { state: 'undone' });
    }

    const changes = await listStackChanges();

    assert.ok(changes.length <= 201);
    assert.ok(changes.some((change) => change.id === kept.id));
  });

  it('sets a damaged file aside instead of writing over it', async () => {
    writeFileSync(STACK_CHANGES_PATH, '[{"id": "half a ch');
    reloadStackChanges();

    assert.deepStrictEqual(await listStackChanges(), []);
    await recordStackChange(draft());

    const folder = dirname(STACK_CHANGES_PATH);
    const [aside, ...others] = readdirSync(folder).filter(
      (file) =>
        file.startsWith(basename(STACK_CHANGES_PATH)) &&
        file.endsWith('.damaged')
    );
    assert.strictEqual(others.length, 0);
    assert.strictEqual(
      readFileSync(`${folder}/${aside}`, 'utf-8'),
      '[{"id": "half a ch'
    );
    rmSync(`${folder}/${aside}`);
  });

  it('starts empty without a file', async () => {
    rmSync(STACK_CHANGES_PATH);
    reloadStackChanges();

    assert.deepStrictEqual(await listStackChanges(), []);
  });

  it('keeps how to undo it from the browser', async () => {
    const change = await recordStackChange(draft());

    assert.ok(!('undo' in toPublicChange(change)));
    assert.strictEqual(toPublicChange(change).id, change.id);
  });

  it('keeps a login for an hour, and never on disk', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const change = await recordStackChange(draft());
      rememberLogins(change.id, { app: { apiKey: 'a-secret-key' } });
      await updateStackChange(change.id, { state: 'applied' });

      assert.ok(!JSON.stringify(onDisk()).includes('a-secret-key'));
      mock.timers.tick(59 * 60 * 1000);
      assert.strictEqual(recallLogins(change.id).app?.apiKey, 'a-secret-key');
      mock.timers.tick(2 * 60 * 1000);
      assert.deepStrictEqual(recallLogins(change.id), {});

      rememberLogins(change.id, { app: { apiKey: 'another-key' } });
      forgetLogins(change.id);
      assert.deepStrictEqual(recallLogins(change.id), {});
    } finally {
      mock.timers.reset();
    }
  });
});
