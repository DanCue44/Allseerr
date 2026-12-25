import type { RadarrSettings } from '@server/lib/settings';
import type { IncomingMessage } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for a Radarr server that keeps its movies in memory. The answers
 * have the shape of the real ones, of a server that can keep several copies
 * of a movie and, with `severalCopies: false`, of one that can not.
 */

export const PROFILES = { ANY: 1, HD_720P: 3, HD_1080P: 4, ULTRA_HD: 5 };

const quality = (id: number, name: string, resolution: number) => ({
  id,
  name,
  source: 'bluray',
  resolution,
  modifier: 'none',
});

export const HD_QUALITY = quality(7, 'Bluray-1080p', 1080);
export const UHD_QUALITY = quality(19, 'Bluray-2160p', 2160);

const buildProfile = (id: number, name: string, allowed: number[]) => ({
  id,
  name,
  upgradeAllowed: false,
  items: [
    {
      quality: quality(6, 'Bluray-720p', 720),
      items: [],
      allowed: allowed.includes(720),
    },
    {
      quality: HD_QUALITY,
      items: [],
      allowed: allowed.includes(1080),
    },
    {
      id: 1003,
      name: 'WEB 2160p',
      items: [
        { quality: quality(18, 'WEBDL-2160p', 2160), items: [], allowed: true },
        {
          quality: quality(17, 'WEBRip-2160p', 2160),
          items: [],
          allowed: true,
        },
      ],
      allowed: allowed.includes(2160),
    },
    {
      quality: UHD_QUALITY,
      items: [],
      allowed: allowed.includes(2160),
    },
  ],
});

type Quality = ReturnType<typeof quality>;

export interface FakeFile {
  id: number;
  quality: Quality;
}

export interface FakeCopy {
  // 0 for the first copy
  id: number;
  edition: string;
  qualityProfileId: number;
  monitored: boolean;
  file?: FakeFile;
}

export interface FakeMovie {
  id: number;
  tmdbId: number;
  title: string;
  path: string;
  tags: number[];
  isAvailable: boolean;
  // The first one is the movie itself
  copies: FakeCopy[];
}

interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  body: Record<string, unknown>;
}

type Answer = [status: number, body?: unknown];

const readBody = async (req: IncomingMessage): Promise<Call['body']> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString();

  return text ? JSON.parse(text) : {};
};

export class FakeMovieServer {
  public movies: FakeMovie[] = [];
  public queue: Record<string, unknown>[] = [];
  public history: Record<string, unknown>[] = [];
  public calls: Call[] = [];
  public profiles = [
    buildProfile(PROFILES.ANY, 'Any', [720, 1080, 2160]),
    buildProfile(PROFILES.HD_720P, 'HD-720p', [720]),
    buildProfile(PROFILES.HD_1080P, 'HD-1080p', [1080]),
    buildProfile(PROFILES.ULTRA_HD, 'Ultra-HD', [2160]),
  ];
  // The folder 4K copies get on their own, empty for next to the other copy
  public fourKFolder = '';
  // Paths that answer with an error
  public broken: RegExp | undefined;

  private severalCopies: boolean;
  private nextId = 100;
  private server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const call: Call = {
      method: req.method ?? 'GET',
      path: url.pathname.replace('/api/v3', ''),
      query: Object.fromEntries(url.searchParams),
      body: await readBody(req),
    };
    this.calls.push(call);
    const [status, body] = this.broken?.test(call.path)
      ? [500, { message: 'database is locked' }]
      : this.answer(call);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body ?? {}));
  });

  constructor({ severalCopies = true } = {}) {
    this.severalCopies = severalCopies;
  }

  public async start(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve)
    );
  }

  public async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  public reset(): void {
    this.movies = [];
    this.queue = [];
    this.history = [];
    this.calls = [];
    this.fourKFolder = '';
    this.broken = undefined;
  }

  /**
   * The settings of this server, for HD requests only unless told otherwise
   */
  public settings(overrides: Partial<RadarrSettings> = {}): RadarrSettings {
    return {
      id: 0,
      name: 'Movies',
      hostname: '127.0.0.1',
      port: (this.server.address() as AddressInfo).port,
      apiKey: 'test-key',
      useSsl: false,
      baseUrl: '',
      activeProfileId: PROFILES.HD_1080P,
      activeProfileName: 'HD-1080p',
      activeDirectory: '/movies',
      is4k: false,
      minimumAvailability: 'released',
      tags: [],
      isDefault: true,
      syncEnabled: true,
      preventSearch: false,
      tagRequests: false,
      overrideRule: [],
      ...overrides,
    };
  }

  /**
   * The settings with 4K on
   */
  public settingsForBoth(
    overrides: Partial<RadarrSettings> = {}
  ): RadarrSettings {
    return this.settings({
      serves4k: true,
      active4kProfileId: PROFILES.ULTRA_HD,
      active4kProfileName: 'Ultra-HD',
      ...overrides,
    });
  }

  public addMovie(
    copies: Partial<FakeCopy>[],
    overrides: Partial<FakeMovie> = {}
  ): FakeMovie {
    const movie: FakeMovie = {
      id: this.nextId++,
      tmdbId: 550,
      title: 'Test Movie',
      path: '/movies/Test Movie (2024)',
      tags: [],
      isAvailable: true,
      copies: copies.map((copy, index) => ({
        id: index === 0 ? 0 : this.nextId++,
        edition: '',
        qualityProfileId: PROFILES.HD_1080P,
        monitored: true,
        ...copy,
      })),
      ...overrides,
    };
    this.movies.push(movie);

    return movie;
  }

  public file(fileQuality = HD_QUALITY): FakeFile {
    return { id: this.nextId++, quality: fileQuality };
  }

  public callsTo(method: string, path: string): Call[] {
    return this.calls.filter(
      (call) => call.method === method && call.path === path
    );
  }

  /**
   * Everything that changed something on the server
   */
  public get changes(): string[] {
    return this.calls
      .filter(({ method }) => method !== 'GET')
      .map(({ method, path }) => `${method} ${path}`);
  }

  private showFile(movie: FakeMovie, copy: FakeCopy) {
    return (
      copy.file && {
        id: copy.file.id,
        movieId: movie.id,
        ...(this.severalCopies && { movieVersionId: copy.id }),
        relativePath: `${movie.title} ${copy.file.quality.name}.mkv`,
        path: `${movie.path}/${movie.title} ${copy.file.quality.name}.mkv`,
        size: 1000,
        dateAdded: '2026-01-01T00:00:00Z',
        quality: {
          quality: copy.file.quality,
          revision: { version: 1, real: 0, isRepack: false },
        },
        mediaInfo: {
          resolution:
            copy.file.quality.resolution === 2160 ? '3840x1600' : '1920x800',
        },
      }
    );
  }

  private show(movie: FakeMovie) {
    const [first, ...versions] = movie.copies;
    const shown = movie.copies.find((copy) => copy.file) ?? first;

    return {
      id: movie.id,
      tmdbId: movie.tmdbId,
      title: movie.title,
      titleSlug: String(movie.tmdbId),
      year: 2024,
      path: movie.path,
      folderName: movie.path,
      qualityProfileId: first.qualityProfileId,
      monitored: first.monitored,
      minimumAvailability: 'released',
      isAvailable: movie.isAvailable,
      hasFile: movie.copies.some((copy) => copy.file),
      movieFileId: shown.file?.id ?? 0,
      movieFile: this.showFile(movie, shown),
      tags: movie.tags,
      added: '2026-01-01T00:00:00Z',
      ...(this.severalCopies && { edition: first.edition }),
      ...(versions.length > 0 && {
        versions: versions.map((copy) => ({
          id: copy.id,
          movieId: movie.id,
          edition: copy.edition || undefined,
          qualityProfileId: copy.qualityProfileId,
          monitored: copy.monitored,
          movieFileId: copy.file?.id ?? 0,
          hasFile: !!copy.file,
          path: '',
          movieFile: this.showFile(movie, copy),
          added: '2026-01-01T00:00:00Z',
        })),
      }),
    };
  }

  private answer({ method, path, query, body }: Call): Answer {
    const route = `${method} ${path}`;
    const pathId = Number(path.split('/').pop());
    const byId = (id: unknown) => this.movies.find((movie) => movie.id === id);
    const hasProfile = (id: unknown) =>
      this.profiles.some((profile) => profile.id === id);
    const notFound: Answer = [404, { message: 'NotFound' }];

    if (!this.severalCopies && /^\/(config\/fourk|movieversion)/.test(path)) {
      return [404];
    }

    switch (route) {
      case 'GET /system/status':
        return [200, { appName: 'Radarr', version: '6.0.0.1', urlBase: '' }];
      case 'GET /qualityprofile':
      case 'GET /qualityProfile':
        return [200, this.profiles];
      case 'GET /config/fourk':
        return [
          200,
          {
            id: 1,
            qualityProfileId: PROFILES.ULTRA_HD,
            isPicked: false,
            folder: this.fourKFolder,
          },
        ];
      case 'GET /rootfolder':
        return [200, [{ id: 1, path: '/movies', freeSpace: 1, totalSpace: 2 }]];
      case 'GET /tag':
        return [200, [{ id: 1, label: 'requested' }]];
      case 'GET /queue':
        return [200, { totalRecords: this.queue.length, records: this.queue }];
      case 'GET /history/movie':
        return [
          200,
          this.history.filter(
            (record) => record.movieId === Number(query.movieId)
          ),
        ];
      case 'GET /release':
        return [200, []];
      case 'POST /release':
      case 'POST /command':
        return [201, { id: 1 }];
      case 'GET /movie':
        return [
          200,
          this.movies
            .filter(
              (movie) => !query.tmdbId || movie.tmdbId === Number(query.tmdbId)
            )
            .map((movie) => this.show(movie)),
        ];
      case 'GET /movie/lookup': {
        const tmdbId = Number(query.term.replace('tmdb:', ''));
        const movie = this.movies.find((m) => m.tmdbId === tmdbId);
        // The lookup never says which copies there are, nor hasFile
        return [
          200,
          [
            movie
              ? {
                  ...this.show(movie),
                  versions: undefined,
                  hasFile: this.severalCopies
                    ? undefined
                    : this.show(movie).hasFile,
                }
              : { tmdbId, title: 'Test Movie', year: 2024, tags: [] },
          ],
        ];
      }
      case 'POST /movie': {
        const versions = (body.versions ?? []) as FakeCopy[];
        if (!hasProfile(body.qualityProfileId)) {
          return [400, [{ errorMessage: 'Quality Profile does not exist' }]];
        }
        if (this.movies.some((movie) => movie.tmdbId === body.tmdbId)) {
          return [400, [{ errorMessage: 'This movie has already been added' }]];
        }
        const movie = this.addMovie(
          [
            {
              qualityProfileId: body.qualityProfileId as number,
              monitored: body.monitored as boolean,
            },
            ...(this.severalCopies
              ? versions.map(({ qualityProfileId, monitored }) => ({
                  qualityProfileId,
                  monitored,
                }))
              : []),
          ],
          {
            tmdbId: body.tmdbId as number,
            title: body.title as string,
            path: `${body.rootFolderPath}/${body.title}`,
            tags: body.tags as number[],
          }
        );
        return [201, this.show(movie)];
      }
      case 'PUT /movie': {
        const movie = byId(body.id);
        if (!movie) {
          return notFound;
        }
        movie.copies[0].qualityProfileId = body.qualityProfileId as number;
        movie.copies[0].monitored = body.monitored as boolean;
        movie.tags = body.tags as number[];
        return [202, this.show(movie)];
      }
      case 'PUT /movie/editor': {
        for (const movie of (body.movieIds as number[]).map(byId)) {
          if (!movie) {
            return notFound;
          }
          const [first] = movie.copies;
          first.monitored = (body.monitored ?? first.monitored) as boolean;
          first.qualityProfileId = (body.qualityProfileId ??
            first.qualityProfileId) as number;
          if (body.applyTags === 'add') {
            movie.tags = [
              ...new Set([...movie.tags, ...(body.tags as number[])]),
            ];
          }
        }
        return [202, []];
      }
      case 'POST /movieversion': {
        const movie = byId(body.movieId);
        if (!movie) {
          return notFound;
        }
        if (!hasProfile(body.qualityProfileId)) {
          return [400, [{ errorMessage: 'Quality Profile does not exist' }]];
        }
        const edition = (body.edition ?? '') as string;
        if (
          movie.copies.some(
            (copy) =>
              copy.qualityProfileId === body.qualityProfileId &&
              copy.edition === edition
          )
        ) {
          return [
            409,
            {
              message:
                'The movie already wants any edition with this quality profile',
            },
          ];
        }
        const copy: FakeCopy = {
          id: this.nextId++,
          edition,
          qualityProfileId: body.qualityProfileId as number,
          monitored: body.monitored as boolean,
        };
        movie.copies.push(copy);
        return [201, { ...copy, movieId: movie.id, hasFile: false }];
      }
      case 'PUT /movieversion/monitor':
        for (const movie of this.movies) {
          for (const copy of movie.copies.slice(1)) {
            if ((body.movieVersionIds as number[]).includes(copy.id)) {
              copy.monitored = body.monitored as boolean;
            }
          }
        }
        return [200, {}];
    }

    if (method === 'GET' && /^\/movie\/\d+$/.test(path)) {
      const movie = byId(pathId);
      return movie ? [200, this.show(movie)] : notFound;
    }
    if (method === 'DELETE' && /^\/movie\/\d+$/.test(path)) {
      this.movies = this.movies.filter((movie) => movie.id !== pathId);
      return [200];
    }
    if (method === 'DELETE' && /^\/moviefile\/\d+$/.test(path)) {
      for (const movie of this.movies) {
        for (const copy of movie.copies) {
          if (copy.file?.id === pathId) {
            copy.file = undefined;
          }
        }
      }
      return [200];
    }
    if (method === 'DELETE' && /^\/movieversion\/\d+$/.test(path)) {
      const movie = this.movies.find((m) =>
        m.copies.slice(1).some((copy) => copy.id === pathId)
      );
      if (!movie) {
        return notFound;
      }
      const copy = movie.copies.find(({ id }) => id === pathId);
      if (copy?.file && query.deleteFiles === undefined) {
        return [409, { message: 'The version has a file' }];
      }
      movie.copies = movie.copies.filter(({ id }) => id !== pathId);
      return [200];
    }

    return [404];
  }
}
