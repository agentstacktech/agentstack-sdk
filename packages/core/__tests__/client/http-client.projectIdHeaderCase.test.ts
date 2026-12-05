import { describe, expect, it } from '@jest/globals';
import { HTTPClient } from '../../src/client/http-client';

describe('HTTPClient project id header canonicalization', () => {
  it('drops duplicate lowercase x-project-id and keeps X-Project-ID', () => {
    const client = new HTTPClient({ projectId: 1, baseURL: 'https://example.test' });
    const headers = (client as unknown as { buildHeaders: (h: Record<string, string>, url?: string) => Record<string, string> }).buildHeaders(
      { 'X-Project-ID': '1444', 'x-project-id': '1444' },
      '/api/projects/1444/overview',
    );
    expect(headers['X-Project-ID']).toBe('1444');
    expect(headers['x-project-id']).toBeUndefined();
  });

  it('prefers X-Project-ID when only lowercase was supplied', () => {
    const client = new HTTPClient({ projectId: 1, baseURL: 'https://example.test' });
    const headers = (client as unknown as { buildHeaders: (h: Record<string, string>, url?: string) => Record<string, string> }).buildHeaders(
      { 'x-project-id': '909734' },
      '/api/hosting/buckets',
    );
    expect(headers['X-Project-ID']).toBe('909734');
    expect(headers['x-project-id']).toBeUndefined();
  });
});