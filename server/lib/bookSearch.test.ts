import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { OlSearchDoc } from '@server/api/openlibrary/interfaces';
import { dedupeBookDocs } from '@server/lib/bookSearch';

const doc = (key: string, title: string, extra: Partial<OlSearchDoc> = {}) =>
  ({
    key: `/works/${key}`,
    title,
    author_key: ['OL1A'],
    author_name: ['Devashish Sardana'],
    ...extra,
  }) as OlSearchDoc;

describe('dedupeBookDocs', () => {
  it('shows one book listed twice, keeping the one with a cover', () => {
    const kept = dedupeBookDocs([
      doc('OL46165210W', 'The Girl in the Glass Case'),
      doc('OL27409542W', 'Girl in the Glass Case', { cover_i: 12 }),
    ]);
    assert.deepEqual(
      kept.map((d) => d.key),
      ['/works/OL27409542W']
    );
  });

  it('matches an author OpenLibrary keeps twice, one letter apart', () => {
    const kept = dedupeBookDocs([
      doc('OL27409542W', 'Girl in the Glass Case', { cover_i: 14643025 }),
      doc('OL46165210W', 'The Girl in the Glass Case', {
        author_key: ['OL16647220A'],
        author_name: ['Devanshish Sardana'],
      }),
    ]);
    assert.deepEqual(
      kept.map((d) => d.key),
      ['/works/OL27409542W']
    );
  });

  it('keeps authors more than one letter apart', () => {
    const kept = dedupeBookDocs([
      doc('OL1W', 'Home', {
        author_key: ['OL1A'],
        author_name: ['Toni Morrison'],
      }),
      doc('OL2W', 'Home', {
        author_key: ['OL2A'],
        author_name: ['Tom Morris'],
      }),
    ]);
    assert.equal(kept.length, 2);
  });

  it('keeps the one already requested over the one with a cover', () => {
    const kept = dedupeBookDocs(
      [
        doc('OL1W', 'Girl in the Glass Case'),
        doc('OL2W', 'Girl in the Glass Case', { cover_i: 12 }),
      ],
      (d) => d.key === '/works/OL1W'
    );
    assert.deepEqual(
      kept.map((d) => d.key),
      ['/works/OL1W']
    );
  });

  it('keeps books by different authors and different subtitles apart', () => {
    const kept = dedupeBookDocs([
      doc('OL1W', 'Dune'),
      doc('OL2W', 'Dune', { author_key: ['OL9A'], author_name: ['Someone'] }),
      doc('OL3W', 'Dune', { subtitle: 'The Graphic Novel' }),
      doc('OL4W', 'Dune', { subtitle: 'Book Two' }),
    ]);
    assert.deepEqual(
      kept.map((d) => d.key),
      ['/works/OL1W', '/works/OL2W', '/works/OL3W', '/works/OL4W']
    );
  });
});
