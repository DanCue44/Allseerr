import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { AudiobookshelfAdminAPI } from '@server/api/userAccess/audiobookshelfAdmin';
import {
  KavitaAdminAPI,
  parseKavitaInviteLink,
} from '@server/api/userAccess/kavitaAdmin';
import { KomgaAdminAPI } from '@server/api/userAccess/komgaAdmin';
import { matchAccount } from '@server/api/userAccess/types';
import { KavitaAgeRating } from '@server/lib/userAccess/ageLimits';
import {
  startFakeAudiobookshelf,
  startFakeKavita,
  startFakeKomga,
} from '@server/test/fakeApps';

const access = {
  enabled: true,
  libraryIds: null,
  ageLimit: null,
  includeUnrated: false,
} as const;

describe('matchAccount', () => {
  const accounts = [
    { id: '1', username: 'Sam', email: 'sam@example.com' },
    { id: '2', username: 'alex', email: 'Alex@Example.com' },
  ];

  it('matches by id, then username, then email, ignoring case', () => {
    assert.equal(matchAccount(accounts, { remoteUserId: '2' })?.id, '2');
    assert.equal(matchAccount(accounts, { username: 'sam' })?.id, '1');
    assert.equal(
      matchAccount(accounts, { username: 'nobody', email: 'alex@example.com' })
        ?.id,
      '2'
    );
    assert.equal(matchAccount(accounts, { username: 'nobody' }), null);
  });
});

describe('parseKavitaInviteLink', () => {
  it('reads the token and email of an invite link', () => {
    assert.deepEqual(
      parseKavitaInviteLink(
        'http://kavita:5000/registration/confirm-email?token=a%2Bb&email=kid%40example.com'
      ),
      { token: 'a+b', email: 'kid@example.com' }
    );
    assert.equal(parseKavitaInviteLink('http://kavita/'), null);
  });
});

describe('AudiobookshelfAdminAPI', () => {
  let abs: Awaited<ReturnType<typeof startFakeAudiobookshelf>>;
  let client: AudiobookshelfAdminAPI;

  before(async () => {
    abs = await startFakeAudiobookshelf('abs-key');
    client = new AudiobookshelfAdminAPI({ url: abs.url, apiKey: 'abs-key' });
  });
  after(() => abs.close());

  it('checks that the key belongs to an admin', async () => {
    assert.deepEqual(await client.test(), { version: '2.37.1' });
    await assert.rejects(
      new AudiobookshelfAdminAPI({ url: abs.url, apiKey: 'wrong' }).test(),
      /answered 401/
    );
  });

  it('makes a listener account and turns it off without access', async () => {
    const account = await client.createAccount({
      ...access,
      ageLimit: 'teen',
      libraryIds: ['lib-audio'],
      username: 'sam',
      email: 'sam@example.com',
      password: 'pw-1234',
    });
    const user = abs.users.find((u) => u.id === account.id)!;

    assert.equal(user.type, 'user');
    assert.equal(user.isActive, true);
    assert.equal(user.permissions.accessAllLibraries, false);
    assert.deepEqual(user.permissions.librariesAccessible, ['lib-audio']);
    // Any age limit hides explicit books
    assert.equal(user.permissions.accessExplicitContent, false);
    assert.equal(user.permissions.update, false);

    await client.updateAccount(account, { ...access, enabled: false });
    assert.equal(user.isActive, false);
    assert.equal(user.permissions.accessAllLibraries, true);

    await client.setPassword(account, 'pw-5678');
    assert.equal(user.password, 'pw-5678');

    assert.equal(
      (await client.findAccount({ email: 'SAM@example.com' }))?.id,
      account.id
    );
    await client.deleteAccount(account);
    assert.equal(await client.findAccount({ username: 'sam' }), null);
  });

  it('leaves the root user alone', async () => {
    await client.updateAccount(
      { id: 'root', username: 'root' },
      { ...access, enabled: false }
    );
    assert.equal(abs.users.find((u) => u.id === 'root')?.isActive, true);
  });
});

describe('KavitaAdminAPI', () => {
  let kavita: Awaited<ReturnType<typeof startFakeKavita>>;
  let client: KavitaAdminAPI;

  before(async () => {
    kavita = await startFakeKavita('kavita-key');
    client = new KavitaAdminAPI({ url: kavita.url, apiKey: 'kavita-key' });
  });
  after(() => kavita.close());

  it('signs in with the API key and lists the libraries', async () => {
    assert.deepEqual(await client.test(), { version: '0.9.1.4' });
    assert.deepEqual(await client.getLibraries(), [
      { id: '1', name: 'Comics' },
      { id: '2', name: 'Manga' },
    ]);
  });

  it('invites, confirms and then limits a new reader', async () => {
    const account = await client.createAccount({
      ...access,
      ageLimit: 'kids',
      libraryIds: ['2'],
      username: 'kid',
      email: 'kid@example.com',
      password: 'pw-1234',
    });
    const member = kavita.members.find((m) => String(m.id) === account.id)!;

    assert.equal(account.username, 'kid');
    assert.equal(member.isPending, false);
    assert.equal(member.password, 'pw-1234');
    assert.deepEqual(
      member.libraries.map((l) => l.name),
      ['Manga']
    );
    assert.deepEqual(member.ageRestriction, {
      ageRating: KavitaAgeRating.G,
      includeUnknowns: false,
    });
    assert.ok(member.roles.includes('Login'));

    // All libraries is every library Kavita has
    await client.updateAccount(account, { ...access, ageLimit: 'kids' });
    assert.deepEqual(
      member.libraries.map((l) => l.id),
      [1, 2]
    );

    await client.updateAccount(account, { ...access, canDownload: false });
    assert.ok(member.roles.includes('Login'));
    assert.equal(member.roles.includes('Download'), false);

    // Without access the account stays but cannot sign in
    await client.updateAccount(account, { ...access, enabled: false });
    assert.equal(member.roles.includes('Login'), false);
    assert.deepEqual(member.libraries, []);
  });

  it('signs in again when its token expired', async () => {
    kavita.expireTokens();
    assert.ok((await client.getLibraries()).length > 0);
  });

  it('never changes an admin', async () => {
    await client.updateAccount(
      { id: '1', username: 'admin' },
      { ...access, enabled: false }
    );
    assert.deepEqual(kavita.members[0].roles, ['Admin']);
  });

  it('resets passwords and deletes accounts', async () => {
    const account = (await client.findAccount({ username: 'kid' }))!;
    await client.setPassword(account, 'pw-9999');
    assert.equal(
      kavita.members.find((m) => m.username === 'kid')?.password,
      'pw-9999'
    );
    await client.deleteAccount(account);
    assert.equal(await client.findAccount({ username: 'kid' }), null);
  });
});

describe('KomgaAdminAPI', () => {
  let komga: Awaited<ReturnType<typeof startFakeKomga>>;
  let client: KomgaAdminAPI;

  before(async () => {
    komga = await startFakeKomga('komga-key');
    client = new KomgaAdminAPI({ url: komga.url, apiKey: 'komga-key' });
  });
  after(() => komga.close());

  it('checks that the key belongs to an admin', async () => {
    assert.deepEqual(await client.test(), { version: '1.29.1' });
  });

  it('makes a reader by email and turns it off without access', async () => {
    const account = await client.createAccount({
      ...access,
      ageLimit: 'tween',
      includeUnrated: true,
      libraryIds: ['km'],
      username: 'kid',
      email: 'kid@example.com',
      password: 'pw-1234',
    });
    const user = komga.users.find((u) => u.id === account.id)!;

    assert.equal(account.username, 'kid@example.com');
    assert.deepEqual(user.roles, ['PAGE_STREAMING', 'FILE_DOWNLOAD']);
    assert.equal(user.sharedAllLibraries, false);
    assert.deepEqual(user.sharedLibrariesIds, ['km']);
    assert.deepEqual(user.ageRestriction, { age: 13, restriction: 'EXCLUDE' });

    await client.updateAccount(account, { ...access, canDownload: false });
    assert.deepEqual(user.roles, ['PAGE_STREAMING']);

    await client.updateAccount(account, { ...access, enabled: false });
    assert.deepEqual(user.roles, []);
    assert.deepEqual(user.sharedLibrariesIds, []);
    assert.equal(user.sharedAllLibraries, false);

    await client.setPassword(account, 'pw-5678');
    assert.equal(user.password, 'pw-5678');
    await client.deleteAccount(account);
    assert.equal(await client.findAccount({ email: 'kid@example.com' }), null);
  });

  it('gives a local user without email an address Komga accepts', async () => {
    const account = await client.createAccount({
      ...access,
      username: 'nomail',
      password: 'pw-1234',
    });
    assert.equal(account.username, 'nomail@allseerr.invalid');
  });
});

describe('listing accounts for linking', () => {
  let abs: Awaited<ReturnType<typeof startFakeAudiobookshelf>>;
  let kavita: Awaited<ReturnType<typeof startFakeKavita>>;
  let komga: Awaited<ReturnType<typeof startFakeKomga>>;

  before(async () => {
    abs = await startFakeAudiobookshelf('abs-key');
    kavita = await startFakeKavita('kavita-key');
    komga = await startFakeKomga('komga-key');
  });
  after(async () => {
    await abs.close();
    await kavita.close();
    await komga.close();
  });

  it('lists every Audiobookshelf account and which are admins', async () => {
    abs.users.push({
      id: 'abs-fam',
      username: 'FamilyReader',
      email: null,
      type: 'user',
      isActive: true,
      permissions: {},
    });
    const client = new AudiobookshelfAdminAPI({
      url: abs.url,
      apiKey: 'abs-key',
    });

    assert.deepEqual(await client.listAccounts(), [
      { id: 'root', username: 'root', email: null, isAdmin: true },
      { id: 'abs-fam', username: 'FamilyReader', email: null, isAdmin: false },
    ]);
    assert.equal(
      await client.setEmail(
        { id: 'abs-fam', username: 'FamilyReader' },
        'fam@example.com'
      ),
      true
    );
    assert.equal(abs.users[1].email, 'fam@example.com');
  });

  it('lists Kavita accounts and sets an email, keeping roles and libraries', async () => {
    kavita.members.push({
      id: 5,
      username: 'reader',
      email: 'old@example.com',
      isPending: false,
      roles: ['Login', 'Download', 'Pleb'],
      libraries: [{ id: 2, name: 'Manga' }],
      ageRestriction: { ageRating: 9, includeUnknowns: false },
      identityProvider: 0,
    });
    const client = new KavitaAdminAPI({
      url: kavita.url,
      apiKey: 'kavita-key',
    });

    const accounts = await client.listAccounts();
    assert.deepEqual(
      accounts.map(({ id, isAdmin }) => [id, isAdmin]),
      [
        ['1', true],
        ['5', false],
      ]
    );

    assert.equal(
      await client.setEmail(
        { id: '5', username: 'reader' },
        'reader@example.com'
      ),
      true
    );
    const member = kavita.members.find((m) => m.id === 5);
    assert.equal(member?.email, 'reader@example.com');
    assert.deepEqual(
      member?.libraries.map((l) => l.id),
      [2]
    );
    assert.deepEqual(member?.ageRestriction, {
      ageRating: 9,
      includeUnknowns: false,
    });
    assert.deepEqual(member?.roles, ['Login', 'Download', 'Pleb']);

    // Kavita keeps the email of the account the admin key belongs to
    assert.equal(
      await client.setEmail({ id: '1', username: 'admin' }, 'me@example.com'),
      false
    );
  });

  it('reads what an account can see now', async () => {
    const absClient = new AudiobookshelfAdminAPI({
      url: abs.url,
      apiKey: 'abs-key',
    });
    abs.users.push({
      id: 'abs-limited',
      username: 'limited',
      email: null,
      type: 'user',
      isActive: true,
      permissions: {
        download: false,
        accessAllLibraries: false,
        librariesAccessible: ['lib-ebooks'],
      },
    });
    assert.deepEqual(
      await absClient.getAccountAccess({ id: 'abs-limited', username: '' }),
      { libraryIds: ['lib-ebooks'], canDownload: false }
    );
    assert.deepEqual(
      await absClient.getAccountAccess({ id: 'root', username: '' }),
      { libraryIds: null, canDownload: true }
    );

    const kavitaClient = new KavitaAdminAPI({
      url: kavita.url,
      apiKey: 'kavita-key',
    });
    // Every library is all of them
    assert.deepEqual(
      await kavitaClient.getAccountAccess({ id: '1', username: 'admin' }),
      { libraryIds: null, canDownload: true }
    );
    assert.deepEqual(
      await kavitaClient.getAccountAccess({ id: '5', username: 'reader' }),
      { libraryIds: ['2'], canDownload: true }
    );

    const komgaClient = new KomgaAdminAPI({
      url: komga.url,
      apiKey: 'komga-key',
    });
    komga.users.push({
      id: 'komga-kid',
      email: 'kid@example.com',
      roles: ['PAGE_STREAMING'],
      sharedAllLibraries: false,
      sharedLibrariesIds: ['km'],
    });
    assert.deepEqual(
      await komgaClient.getAccountAccess({ id: 'komga-kid', username: '' }),
      { libraryIds: ['km'], canDownload: false }
    );
    komga.users.pop();
  });

  it('renames accounts, keys still signing in, and knows its own account', async () => {
    const absClient = new AudiobookshelfAdminAPI({
      url: abs.url,
      apiKey: 'abs-key',
    });
    assert.equal(await absClient.ownAccountId(), 'root');
    const key = await absClient.createUserKey(
      { id: 'abs-fam', username: 'FamilyReader' },
      'NoBookEnds'
    );
    await absClient.renameAccount(
      { id: 'abs-fam', username: 'FamilyReader' },
      'familyplex'
    );
    assert.equal(
      abs.users.find((u) => u.id === 'abs-fam')?.username,
      'familyplex'
    );
    assert.equal(
      await absClient.isUserKeyValid(
        { id: 'abs-fam', username: 'familyplex' },
        key?.key ?? ''
      ),
      true
    );
    await assert.rejects(
      absClient.renameAccount({ id: 'abs-fam', username: '' }, 'root'),
      /Username already taken/
    );

    const kavitaClient = new KavitaAdminAPI({
      url: kavita.url,
      apiKey: 'kavita-key',
    });
    assert.equal(await kavitaClient.ownAccountId(), '1');
    // The key's own account can be renamed too
    await kavitaClient.renameAccount({ id: '1', username: 'admin' }, 'dan');
    assert.equal(kavita.members[0].username, 'dan');
    assert.deepEqual(kavita.members[0].roles, ['Admin']);
    await kavitaClient.renameAccount({ id: '1', username: 'dan' }, 'admin');

    const komgaClient = new KomgaAdminAPI({
      url: komga.url,
      apiKey: 'komga-key',
    });
    assert.equal(await komgaClient.ownAccountId(), 'admin');
    assert.equal(
      (komgaClient as { renameAccount?: unknown }).renameAccount,
      undefined
    );
  });

  it('lists Komga accounts by their email', async () => {
    const client = new KomgaAdminAPI({ url: komga.url, apiKey: 'komga-key' });

    assert.deepEqual(await client.listAccounts(), [
      {
        id: 'admin',
        username: 'admin@example.com',
        email: 'admin@example.com',
        isAdmin: true,
      },
    ]);
  });
});
