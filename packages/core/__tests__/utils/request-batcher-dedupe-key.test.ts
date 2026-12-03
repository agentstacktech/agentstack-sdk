import { batchGetDedupeKey, normalizeBatchSubUrl } from '../../src/utils/request-batcher';

describe('normalizeBatchSubUrl', () => {
  it('prefixes commerce merchant paths with /api', () => {
    expect(normalizeBatchSubUrl('/commerce/merchant/listings')).toBe(
      '/api/commerce/merchant/listings',
    );
  });
});

describe('batchGetDedupeKey', () => {
  it('returns null for non-GET', () => {
    expect(batchGetDedupeKey('POST', '/api/x', { a: 1 })).toBeNull();
  });

  it('is stable across param key order', () => {
    const a = batchGetDedupeKey('GET', '/api/seo/meta', { path: '/a', locale: 'en' });
    const b = batchGetDedupeKey('GET', '/api/seo/meta', { locale: 'en', path: '/a' });
    expect(a).toBe(b);
  });

  it('differs when URL differs', () => {
    const a = batchGetDedupeKey('GET', '/api/seo/meta', {});
    const b = batchGetDedupeKey('GET', '/api/seo/other', {});
    expect(a).not.toBe(b);
  });

  it('keeps same URL requests with different project headers separate', () => {
    const a = batchGetDedupeKey('GET', '/api/projects/current', {}, {
      'X-Project-ID': '42',
    });
    const b = batchGetDedupeKey('GET', '/api/projects/current', {}, {
      'x-project-id': '43',
    });
    const sameScopeDifferentCase = batchGetDedupeKey(
      'GET',
      '/api/projects/current',
      {},
      { 'x-PrOjEcT-Id': '42' },
    );

    expect(a).not.toBe(b);
    expect(a).toBe(sameScopeDifferentCase);
  });

  it('uses SDK project scope when a sub-request has no project header', () => {
    const project42 = batchGetDedupeKey(
      'GET',
      '/api/projects/current',
      {},
      undefined,
      '42',
      3,
    );
    const project43 = batchGetDedupeKey(
      'GET',
      '/api/projects/current',
      {},
      undefined,
      '43',
      4,
    );
    const defaultHeader = batchGetDedupeKey(
      'GET',
      '/api/projects/current',
      {},
      { 'x-project-id': '42' },
      '42',
      3,
    );
    const sameProjectAfterSwitch = batchGetDedupeKey(
      'GET',
      '/api/projects/current',
      {},
      { 'X-Project-ID': '42' },
      '42',
      4,
    );

    expect(project42).not.toBe(project43);
    expect(defaultHeader).not.toBe(project43);
    expect(defaultHeader).toBe(project42);
    expect(sameProjectAfterSwitch).not.toBe(defaultHeader);
  });
});
