import type { HTTPClient } from '../../src/client/http-client';
import { AgentIntegrations, type ContentPatch } from '../../src/modules/AgentIntegrations';

describe('content factory REST methods', () => {
  const post = jest.fn().mockResolvedValue({ data: {} });
  const get = jest.fn().mockResolvedValue({ data: {} });
  const patch = jest.fn().mockResolvedValue({ data: { id: 'item', rev: 5 } });
  const integrations = new AgentIntegrations({ post, get, patch } as unknown as HTTPClient);

  beforeEach(() => { post.mockClear(); get.mockClear(); patch.mockClear(); });

  it('sends a revision-bound partial edit and returns the saved item', async () => {
    const changes: ContentPatch = { target_changes: [{ target_id: 'target', body: 'Edited' }] };
    const result = await integrations.contentItemPatch(7, 'item/id', { rev: 4, patch: changes });
    expect(patch).toHaveBeenCalledWith('/projects/7/content/items/item%2Fid', { rev: 4, patch: changes });
    expect(result.data).toEqual({ id: 'item', rev: 5 });
  });

  it('reads the current item before a revision-bound edit', async () => {
    await integrations.contentItemGet(7, 'item/id');
    expect(get).toHaveBeenCalledWith('/projects/7/content/items/item%2Fid');
  });

  it('sends destination filters as repeated query parameters', async () => {
    await integrations.contentItemList(7, { connection_ids: ['a/b', 'c'], stage: 'draft' });
    expect(get).toHaveBeenCalledWith('/projects/7/content/items?connection_ids=a%2Fb&connection_ids=c',
      { params: { stage: 'draft' } });
  });

  it('forwards preview and approval with the same revision and target', async () => {
    const preview = { rev: 4, target_id: 'target', publish_at: '2030-01-01T12:00:00Z' };
    const schedule = { rev: 4, target_id: 'target', publish_at: preview.publish_at, approval_digest: 'digest' };
    await integrations.contentItemPreview(7, 'item/id', preview);
    await integrations.contentItemSchedule(7, 'item/id', schedule);
    expect(post).toHaveBeenNthCalledWith(1, '/projects/7/content/items/item%2Fid/preview', preview);
    expect(post).toHaveBeenNthCalledWith(2, '/projects/7/content/items/item%2Fid/schedule', schedule);
  });

  it('forwards explicit reconciliation evidence', async () => {
    const body = { rev: 5, target_id: 'target', evidence_url: 'https://example.org/post/1', reason: 'Verified' };
    await integrations.contentItemReconcile(7, 'item', body);
    expect(post).toHaveBeenCalledWith('/projects/7/content/items/item/reconcile', body);
  });
});
