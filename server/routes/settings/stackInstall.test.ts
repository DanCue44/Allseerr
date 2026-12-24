import assert from 'node:assert/strict';
import { appendFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

import {
  dropInstallRun,
  forgetInstallRun,
  installFolder,
} from '@server/lib/stack/installRun';
import type { InstallTarget } from '@server/lib/stack/installTarget';
import { createStackRoutes } from '@server/routes/settings/stack';
import { settleBackgroundTasks } from '@server/utils/backgroundTasks';
import express from 'express';
import request from 'supertest';

const login = { username: 'owner', password: 'correct horse' };

const appWith = (
  target: InstallTarget | undefined = {
    platform: 'unraid',
    container: 'Allseerr',
  },
  taken: number[] = []
) => {
  const app = express();
  app.use(express.json());
  app.use(
    '/stack',
    createStackRoutes({
      discovery: { docker: null },
      install: {
        target: async () => target,
        takenPorts: async () => new Set(taken),
      },
    })
  );
  app.use(
    (
      err: { status?: number; message?: string },
      _req: express.Request,
      res: express.Response,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      _next: express.NextFunction
    ) => {
      res.status(err.status ?? 500).json({ message: err.message });
    }
  );
  return app;
};

const says = (...lines: string[]) => {
  const report = readdirSync(installFolder()).find((name) =>
    name.startsWith('report-')
  );
  appendFileSync(
    path.join(installFolder(), report ?? 'none'),
    `${lines.join('\n')}\n`
  );
};

afterEach(async () => {
  await settleBackgroundTasks();
  await dropInstallRun().catch(() => undefined);
  await forgetInstallRun();
});

describe('the install routes', () => {
  it('says whether apps can be installed here', async () => {
    const here = await request(appWith()).get('/stack/environment');
    assert.deepEqual(here.body.install, { platform: 'unraid' });
  });

  it('refuses where there is no container to paste a line for', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      createStackRoutes({
        discovery: { docker: null },
        install: { target: async () => undefined },
      })
    );
    app.use(
      (
        err: { status?: number },
        _req: express.Request,
        res: express.Response,
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        _next: express.NextFunction
      ) => {
        res.status(err.status ?? 500).json({});
      }
    );
    const environment = await request(app).get('/environment');
    assert.equal(environment.body.install, null);
    for (const route of ['/install/plan', '/install']) {
      const answer = await request(app)
        .post(route)
        .send({ apps: ['radarr'], ...login });
      assert.equal(answer.status, 409);
    }
  });

  it('answers with the list, and with what is wrong with it', async () => {
    const app = appWith(undefined, [7878]);
    const good = await request(app)
      .post('/stack/install/plan')
      .send({ apps: ['radarr'] });
    assert.equal(good.status, 200);
    assert.equal(good.body.plan.apps[0].port, 7879);
    assert.equal(good.body.plan.apps[0].portMoved, true);

    const bad = await request(app)
      .post('/stack/install/plan')
      .send({ apps: ['radarr'], mediaFolder: '/mnt/user/`id`' });
    assert.deepEqual(bad.body.problems, [
      { code: 'folder_invalid', field: 'mediaFolder' },
    ]);
    assert.equal(
      (
        await request(app)
          .post('/stack/install/plan')
          .send({ apps: ['x'] })
      ).status,
      400
    );
  });

  it('goes from the line to the end', async () => {
    const app = appWith();
    assert.equal((await request(app).get('/stack/install')).body.state, 'none');
    const started = await request(app)
      .post('/stack/install')
      .send({ apps: ['radarr'], ...login });
    assert.equal(started.status, 201);
    assert.equal(started.body.state, 'waiting');
    assert.match(started.body.line, /^docker exec Allseerr cat .*\| bash$/);
    assert.ok(!JSON.stringify(started.body).includes(login.password));

    const script = await request(app).get('/stack/install/script');
    assert.match(script.body.script, /<ApiKey>\u2022+<\/ApiKey>/);

    says('running 1');
    assert.equal((await request(app).delete('/stack/install')).status, 409);
    says('taken radarr port 7878 other', 'used 7878', 'stopped taken');
    const stopped = await request(app).get('/stack/install');
    assert.equal(stopped.body.state, 'stopped');
    assert.equal(stopped.body.proposal.choices.changes.radarr.port, 7879);
    assert.equal((await request(app).get('/stack/install/script')).status, 404);

    // The new line, without typing the login again
    const again = await request(app)
      .post('/stack/install')
      .send(stopped.body.proposal.choices);
    assert.equal(again.status, 201, again.body.message);
    assert.equal(again.body.apps[0].port, 7879);
    assert.equal((await request(app).delete('/stack/install')).status, 204);
  });

  it('takes no login the apps could not use', async () => {
    for (const bad of [
      { username: 'a:b', password: 'correct horse' },
      { username: 'owner', password: 'short' },
      { username: 'owner' },
      {},
    ]) {
      const answer = await request(appWith())
        .post('/stack/install')
        .send({ apps: ['radarr'], ...bad });
      assert.equal(answer.status, 400, JSON.stringify(bad));
    }
  });
});
