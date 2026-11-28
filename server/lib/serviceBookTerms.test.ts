import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  getServiceBookTerm,
  rememberServiceBookTerm,
  resetServiceBookTerms,
} from '@server/lib/serviceBookTerms';

describe('serviceBookTerms', () => {
  beforeEach(() => resetServiceBookTerms());

  it('keeps the title and author a result was shown with', () => {
    rememberServiceBookTerm('gr:1', ' Mazywood ', 'Tananarive Due');
    assert.equal(getServiceBookTerm('gr:1'), 'Mazywood Tananarive Due');
  });

  it('keeps the title alone when there is no author', () => {
    rememberServiceBookTerm('gr:2', 'Crownfall');
    assert.equal(getServiceBookTerm('gr:2'), 'Crownfall');
  });

  it('ignores an empty id or title', () => {
    rememberServiceBookTerm('', 'Title', 'Author');
    rememberServiceBookTerm('gr:3', '', '');
    assert.equal(getServiceBookTerm('gr:3'), undefined);
  });
});
