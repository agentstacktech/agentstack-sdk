/**
 * Static bucket hosting SDK — genetic: ``sdk.hosting.gen2``.
 */

import { HTTPClient } from '../client/http-client';
import { mcpHostingStep } from '../hosting/mcpHostingStep';
import { blobChunkSource, runResumableUpload } from '../media/resumableUpload';
import { buildHostingZipOpId } from '../media/hostingZipUploadId';
import type { APIResponse } from '../types';

export interface QuickStartBody {
  project_id: number;
  html: string;
  /** Canonical path segment — preferred over deprecated `slug`. */
  bucket_name?: string;
  /** @deprecated Use `bucket_name` for URL path; keep for vanity-only if needed. */
  slug?: string;
  visibility?: string;
  publish?: boolean;
}

export interface QuickStartResult {
  bucket_id: string;
  site_id: string;
  url: string;
  skipped?: boolean;
  edge_ready?: boolean;
  manifest_hash?: string | null;
}

/** Single file row from `GET /hosting/buckets/{id}/files` (LITE-GAP-L11). */
export interface HostingBucketFileRow {
  path: string;
  bytes: number;
}

/** Paginated bucket file list response. */
export interface HostingBucketFilesList {
  files: HostingBucketFileRow[];
  next_cursor?: string | null;
  total?: number;
}

export type ListBucketFilesOptions = {
  prefix?: string;
  limit?: number;
  cursor?: string;
  /** Case-insensitive path substring (LITE-GAP-L7 `?q=`). */
  q?: string;
};

/** Known hosting API `detail` codes (see docs/api/HOSTING_ERROR_CODES.md). */
export type HostingApiErrorCode =
  | 'slug_exists'
  | 'bucket_exists'
  | 'bucket_name_exists'
  | 'sites_max_reached'
  | 'site_not_found'
  | 'bucket_root_missing'
  | 'hosting_quota_exceeded'
  | 'hosting_gate_failed'
  | 'hosting_snapshot_rate_limited'
  | 'hosting_promote_rate_limited';

export interface HostingApiErrorBody {
  detail?: string | { error?: string; issues?: string[] };
  request_id?: string;
}

export interface HostingSitesListResult {
  sites: unknown[];
  quota: Record<string, number>;
  primary_site_bucket_id?: string | null;
}

export interface ProjectHostingPlaneAction {
  id: string;
  label_key: string;
  href_kind: string;
  priority: number;
}

export interface ProjectHostingPlaneV1 {
  schema_version: 1;
  project_id: number;
  ladder: Record<string, boolean>;
  sites: {
    count: number;
    public_count: number;
    primary_public_url?: string | null;
    primary_bucket_id?: string | null;
    primary_public_bucket_slug?: string | null;
    changelog_feed_url?: string | null;
    any_edge_ready: boolean;
    any_pending_edge: boolean;
  };
  quota: Record<string, unknown>;
  apps: Record<string, unknown>;
  next_actions: ProjectHostingPlaneAction[];
  computed_at: string;
}

export interface BucketCreateBody {
  project_id: number;
  bucket_name?: string;
  slug?: string;
  visibility?: string;
  routing_mode?: string;
}

export interface BucketPatchBody {
  project_id: number;
  bucket_name?: string | null;
  slug?: string | null;
  status?: string;
  visibility?: string;
  routing_mode?: string;
  seo_title?: string | null;
  seo_description?: string | null;
  seo_robots?: string | null;
  seo_banner_asset_id?: string | null;
}

export interface HostingContentPatchBody {
  write_mode: string;
  content?: string;
  unified_diff?: string;
  replacements?: Array<{ find: string; replace?: string; count?: number }>;
  expected_sha256?: string;
  dry_run?: boolean;
  allow_shrink?: boolean;
  strict_diff?: boolean;
}

export interface HostingContentPatchResult {
  path?: string;
  content_sha256?: string;
  previous_sha256?: string;
  apply_method?: string;
  dry_run?: boolean;
  preview_content?: string;
  preview_truncated?: boolean;
}

export interface PromoteBuildBody {
  project_id: number;
  branch?: string;
}

export interface HostingImportArchiveResponse {
  success?: boolean;
  job_id?: string | null;
  live_changed?: boolean;
  kind?: string;
  ingress_kind?: string;
  files_written?: number;
  url?: string;
  next_action?: Record<string, unknown>;
  next_actions?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

/** MCP `hosting.site.upload_grant` contract — multipart POST follows (no bytes in JSON). */
export interface HostingUploadGrantResponse {
  success?: boolean;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  form_field?: string;
  max_bytes?: number;
  expires_at?: number;
  bucket_id?: string;
  publish?: boolean;
  state?: string;
  agent_completion?: { done?: boolean; message?: string };
  [key: string]: unknown;
}

export type DeliverSiteZipOptions = {
  mode?: 'merge' | 'replace';
  confirm_site_replace?: boolean;
  confirm_prune?: boolean;
  strip?: 'auto' | 'off';
  publish?: boolean;
  bucket_id?: string;
  bucket_name?: string;
  signal?: AbortSignal;
};

export class AgentHosting {
  /** Use tus-lite resumable upload for ZIPs at or above this size (GA-16). */
  static readonly RESUMABLE_ZIP_THRESHOLD_BYTES = 4 * 1024 * 1024;

  constructor(private client: HTTPClient) {}

  quickStart(body: QuickStartBody) {
    return this.client.post<QuickStartResult>('/hosting/sites/quick-start', body);
  }

  getProjectPlane(projectId: number) {
    return this.client.get<{ success: boolean; data: ProjectHostingPlaneV1 }>(
      `/projects/${projectId}/hosting-plane`,
      { skipCache: true },
    );
  }

  listSites(
    projectId: number,
    options?: { skipBatching?: boolean; skipCache?: boolean },
  ) {
    return this.client.get<HostingSitesListResult>('/hosting/sites', {
      params: { project_id: projectId },
      skipBatching: options?.skipBatching ?? true,
      skipCache: options?.skipCache ?? true,
    });
  }

  setPrimarySite(projectId: number, bucketId: string) {
    return this.client.put<{ ok: boolean; primary_site_bucket_id?: string | null }>(
      '/hosting/primary-site',
      { project_id: projectId, bucket_id: bucketId },
    );
  }

  getQuota(projectId: number) {
    return this.client.get<Record<string, number>>('/hosting/quota', {
      params: { project_id: projectId },
    });
  }

  setReleaseRetention(
    projectId: number,
    body: { releases_max_per_site?: number; release_trees_keep?: number },
  ) {
    return this.client.post<{
      success: boolean;
      releases_max_per_site?: number;
      release_trees_keep?: number;
    }>('/hosting/quota/retention', {
      project_id: projectId,
      ...body,
    });
  }

  createBucket(body: BucketCreateBody) {
    return this.client.post<{ bucket_id: string; site: unknown }>('/hosting/buckets', body);
  }

  patchBucket(bucketId: string, body: BucketPatchBody) {
    return this.client.patch<{ site: unknown }>(`/hosting/buckets/${bucketId}`, body);
  }

  deleteBucket(bucketId: string, projectId: number, purge = false) {
    return this.client.delete<{ ok: boolean; purged: boolean }>(
      `/hosting/buckets/${bucketId}`,
      { params: { project_id: projectId, purge } },
    );
  }

  edgeHealth(projectId: number, bucketId: string) {
    return this.client.get<Record<string, unknown>>(
      `/hosting/buckets/${bucketId}/edge-health`,
      { params: { project_id: projectId }, skipCache: true },
    );
  }

  edgeHealthProject(projectId: number) {
    return this.client.get<{
      project_id: number;
      sites: Record<string, unknown>[];
      unhealthy_count: number;
      unhealthy: Record<string, unknown>[];
    }>(`/hosting/edge-health`, { params: { project_id: projectId }, skipCache: true });
  }

  publishBucket(bucketId: string, projectId: number) {
    return this.client.post<{
      url: string;
      skipped: boolean;
      manifest_hash?: string;
      edge_ready?: boolean;
      live_url_ready?: boolean;
      edge?: Record<string, unknown>;
    }>(`/hosting/buckets/${bucketId}/publish`, { project_id: projectId });
  }

  previewPublish(bucketId: string, projectId: number) {
    return this.client.post<{
      preview_url: string;
      preview_bucket_id: string;
      manifest_hash: string;
      edge_ready?: boolean;
      preview_url_ready?: boolean;
      edge?: Record<string, unknown>;
    }>(`/hosting/buckets/${bucketId}/preview-publish`, { project_id: projectId });
  }

  /**
   * Overlay upload by default on the server (`replace_site=false`).
   * MCP `hosting.deploy_files` needs `confirm_site_replace=true` when replacing the live tree.
   */
  putFilesBatch(
    projectId: number,
    bucketId: string,
    files: { path: string; content?: string; content_base64?: string }[],
    options?: { replace_site?: boolean; confirm_site_replace?: boolean },
  ) {
    return this.client.post<{ paths: string[]; bytes: number; files_written: number }>(
      `/hosting/buckets/${bucketId}/files/batch`,
      {
        project_id: projectId,
        files,
        replace_site: options?.replace_site ?? false,
        confirm_site_replace: options?.confirm_site_replace ?? false,
      },
    );
  }

  /**
   * Deploy static files then optionally publish (UI orchestrator parity).
   * Chunk to 50 files per `putFilesBatch` call when needed.
   */
  async deploySiteFiles(
    projectId: number,
    bucketId: string,
    files: { path: string; content?: string; content_base64?: string }[],
    options?: { publish?: boolean },
  ) {
    const batch = await this.putFilesBatch(projectId, bucketId, files);
    if (options?.publish === false) {
      return { upload: batch.data, publish: undefined };
    }
    const pub = await this.publishBucket(bucketId, projectId);
    return { upload: batch.data, publish: pub.data };
  }

  promoteBuild(bucketId: string, body: PromoteBuildBody) {
    return this.client.post<{
      bytes_copied: number;
      url: string;
      skipped: boolean;
      manifest_hash?: string;
    }>(`/hosting/buckets/${bucketId}/promote-build`, body);
  }

  nameAvailable(
    projectId: number,
    name: string,
    excludeBucketId?: string,
  ) {
    return this.client.get<{ available: boolean; reason?: string }>(
      '/hosting/name-available',
      {
        params: {
          project_id: projectId,
          name,
          ...(excludeBucketId ? { exclude_bucket_id: excludeBucketId } : {}),
        },
      },
    );
  }

  slugAvailable(
    projectId: number,
    slug: string,
    excludeBucketId?: string,
  ) {
    return this.nameAvailable(projectId, slug, excludeBucketId);
  }

  listFiles(
    projectId: number,
    bucketId: string,
    options?: ListBucketFilesOptions,
  ) {
    const q = options?.q?.trim();
    return this.client.get<HostingBucketFilesList>(`/hosting/buckets/${bucketId}/files`, {
      params: {
        project_id: projectId,
        ...(options?.prefix ? { prefix: options.prefix } : {}),
        ...(options?.limit != null ? { limit: options.limit } : {}),
        ...(options?.cursor ? { cursor: options.cursor } : {}),
        ...(q ? { q } : {}),
      },
    });
  }

  /** Alias for {@link listFiles} — typed bucket explorer list (LITE-GAP-L11). */
  listBucketFiles(
    projectId: number,
    bucketId: string,
    options?: ListBucketFilesOptions,
  ) {
    return this.listFiles(projectId, bucketId, options);
  }

  getFile(projectId: number, bucketId: string, path: string) {
    return this.client.get<{
      path: string;
      bytes: number;
      encoding: string;
      content?: string;
      content_base64?: string;
      content_sha256?: string;
    }>(`/hosting/buckets/${bucketId}/files/${path}`, {
      params: { project_id: projectId },
      skipCache: true,
    });
  }

  contentPatchFile(
    projectId: number,
    bucketId: string,
    path: string,
    body: HostingContentPatchBody,
  ) {
    return this.client.post<HostingContentPatchResult>(
      `/hosting/buckets/${bucketId}/files/${path}/content-patch`,
      { project_id: projectId, ...body },
    );
  }

  renameFile(
    projectId: number,
    bucketId: string,
    path: string,
    destPath: string,
  ) {
    return this.client.patch<{ from: string; to: string }>(
      `/hosting/buckets/${bucketId}/files/${path}`,
      { project_id: projectId, dest_path: destPath },
    );
  }

  mkdir(projectId: number, bucketId: string, path: string) {
    return this.client.post<{ path: string; marker: string }>(
      `/hosting/buckets/${bucketId}/files/mkdir`,
      { project_id: projectId, path },
    );
  }

  copyFile(
    projectId: number,
    bucketId: string,
    srcPath: string,
    destPath: string,
  ) {
    return this.client.post<{ from: string; to: string; bytes: number }>(
      `/hosting/buckets/${bucketId}/files/copy`,
      { project_id: projectId, src_path: srcPath, dest_path: destPath },
    );
  }

  bulkDeleteFiles(
    projectId: number,
    bucketId: string,
    body: { paths?: string[]; prefix?: string },
  ) {
    return this.client.post<{ deleted: string[]; count: number }>(
      `/hosting/buckets/${bucketId}/files/bulk-delete`,
      { project_id: projectId, ...body },
    );
  }

  putPage(projectId: number, bucketId: string, path: string, content: string) {
    return this.client.put<{ path: string; bytes: number }>(
      `/hosting/buckets/${bucketId}/files/${path}`,
      content,
      {
        params: { project_id: projectId },
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
    );
  }

  deleteFile(projectId: number, bucketId: string, path: string) {
    return this.client.delete<{ ok?: boolean }>(
      `/hosting/buckets/${bucketId}/files/${path}`,
      { params: { project_id: projectId } },
    );
  }

  createSnapshot(
    bucketId: string,
    body: { project_id: number; label?: string; force?: boolean },
  ) {
    return this.client.post<{ release: Record<string, unknown> }>(
      `/hosting/buckets/${bucketId}/snapshots`,
      body,
    );
  }

  listReleases(
    bucketId: string,
    projectId: number,
    params?: { cursor?: number; limit?: number },
  ) {
    return this.client.get<{ releases: unknown[]; next_cursor?: number | null }>(
      `/hosting/buckets/${bucketId}/releases`,
      { params: { project_id: projectId, ...params } },
    );
  }

  getRelease(releaseUuid: string, projectId: number) {
    return this.client.get<{ release: Record<string, unknown> }>(
      `/hosting/releases/${releaseUuid}`,
      { params: { project_id: projectId } },
    );
  }

  patchRelease(
    releaseUuid: string,
    body: { project_id: number; label?: string; pinned?: boolean },
  ) {
    return this.client.patch<{ release: Record<string, unknown> }>(
      `/hosting/releases/${releaseUuid}`,
      body,
    );
  }

  deleteRelease(releaseUuid: string, projectId: number, purge = false) {
    return this.client.delete<{ ok: boolean; purged: boolean }>(
      `/hosting/releases/${releaseUuid}`,
      { params: { project_id: projectId, purge } },
    );
  }

  promoteRelease(releaseUuid: string, body: { project_id: number }) {
    return this.client.post<{
      url: string;
      skipped: boolean;
      manifest_hash?: string;
      edge_ready?: boolean;
      live_url_ready?: boolean;
      edge?: Record<string, unknown>;
    }>(`/hosting/releases/${releaseUuid}/promote`, body);
  }

  cloneSiteFromRelease(
    releaseUuid: string,
    body: { project_id: number; bucket_name?: string; visibility?: string },
  ) {
    return this.client.post<{ site: unknown; bucket_id: string; release: unknown }>(
      `/hosting/releases/${releaseUuid}/clone-site`,
      body,
    );
  }

  compareRelease(releaseUuid: string, projectId: number) {
    return this.client.get<{
      same_hash: boolean;
      live_hash: string;
      release_hash: string;
    }>(`/hosting/releases/${releaseUuid}/compare`, {
      params: { project_id: projectId },
    });
  }

  importStorageFolder(
    bucketId: string,
    body: { project_id: number; folder_id: string; plane?: 'live' | 'workspace' },
  ) {
    return this.client.post<{
      ok: boolean;
      files_copied: number;
      bytes_copied: number;
      plane?: string;
    }>(`/hosting/buckets/${bucketId}/import-storage`, body);
  }

  importArchive(
    projectId: number,
    bucketId: string,
    body: {
      project_id: number;
      source_url?: string;
      content_base64?: string;
      export_grant?: string;
      source_fetch_headers?: Record<string, string>;
      mode?: 'merge' | 'replace';
      confirm_site_replace?: boolean;
      confirm_prune?: boolean;
      strip?: 'auto' | 'off';
      publish?: boolean;
      dry_run?: boolean;
    },
  ) {
    return this.client.post<HostingImportArchiveResponse>(
      `/hosting/buckets/${bucketId}/import-archive`,
      { ...body, project_id: projectId },
      { skipBatching: true, skipCache: true },
    );
  }

  exportArchive(projectId: number, bucketId: string, body?: { release_uuid?: string }) {
    return this.client.post<{
      success: boolean;
      download_url: string;
      sha256: string;
      file_count: number;
      bytes: number;
      download_headers?: Record<string, string>;
      import_hint?: { action: string; params: Record<string, unknown> };
    }>(`/hosting/buckets/${bucketId}/export-archive`, {
      project_id: projectId,
      ...(body || {}),
    });
  }

  /**
   * Multipart ZIP import into an existing bucket.
   * Uses FormData (not JSON) — documented exception to JSON-only hygiene.
   * Files ≥ {@link AgentHosting.RESUMABLE_ZIP_THRESHOLD_BYTES} use tus-lite resumable upload.
   */
  /**
   * POST a local ZIP to a one-time grant URL from MCP `hosting.site.upload_grant`.
   * Prefer header `X-Ingress-Grant` (MCP returns `headers` + `url` without path token).
   */
  mintUploadGrant(
    projectId: number,
    body: {
      bucket_id?: string;
      bucket_name?: string;
      mode?: 'merge' | 'replace';
      strip?: 'auto' | 'off';
      publish?: boolean;
      confirm_site_replace?: boolean;
      confirm_prune?: boolean;
    },
  ) {
    return this.client.post<HostingUploadGrantResponse>('/mcp/execute', {
      action: 'hosting.site.upload_grant',
      params: { project_id: projectId, ...body },
    });
  }

  /**
   * Mint grant (unless pre-supplied) then POST ZIP to the one-time ingress URL.
   */
  async deliverSiteZip(
    projectId: number,
    bucketId: string,
    file: File | Blob,
    options?: DeliverSiteZipOptions & { grant?: HostingUploadGrantResponse },
  ): Promise<Response> {
    let grant = options?.grant;
    if (!grant?.url) {
      const res = await this.mintUploadGrant(projectId, {
        bucket_id: bucketId,
        bucket_name: options?.bucket_name,
        mode: options?.mode,
        strip: options?.strip,
        publish: options?.publish,
        confirm_site_replace: options?.confirm_site_replace,
        confirm_prune: options?.confirm_prune,
      });
      grant = res.data;
    }
    if (!grant?.url) {
      throw new Error('hosting.site.upload_grant did not return url');
    }
    const cfg = this.client.getConfig();
    const apiOrigin = (cfg.apiBase || cfg.baseUrl || '')
      .replace(/\/+$/, '')
      .replace(/\/api\/?$/, '');
    const grantUrl = grant.url.startsWith('http') ? grant.url : `${apiOrigin}${grant.url}`;
    return this.importZipFromGrant(grantUrl, file, {
      signal: options?.signal,
      headers: grant.headers,
    });
  }

  async importZipFromGrant(
    grantUrl: string,
    file: File | Blob,
    options?: {
      signal?: AbortSignal;
      grantToken?: string;
      headers?: Record<string, string>;
    },
  ): Promise<Response> {
    const form = new FormData();
    form.append('file', file);
    const hdrs: Record<string, string> = { ...(options?.headers ?? {}) };
    const token = options?.grantToken ?? hdrs['X-Ingress-Grant'];
    if (token && !hdrs['X-Ingress-Grant']) {
      hdrs['X-Ingress-Grant'] = token;
    }
    return fetch(grantUrl, { method: 'POST', body: form, headers: hdrs, signal: options?.signal });
  }

  async importZip(
    projectId: number,
    bucketId: string,
    file: File,
    options?: {
      signal?: AbortSignal;
      onProgress?: (uploaded: number, total: number) => void;
      mode?: 'merge' | 'replace';
      confirm_site_replace?: boolean;
      confirm_prune?: boolean;
      strip?: 'auto' | 'off';
      publish?: boolean;
    },
  ): Promise<APIResponse<Record<string, unknown>>> {
    if (file.size >= AgentHosting.RESUMABLE_ZIP_THRESHOLD_BYTES) {
      return this.importZipResumable(projectId, bucketId, file, options);
    }
    const form = new FormData();
    form.append('file', file);
    const params: Record<string, string | number | boolean> = { project_id: projectId };
    if (options?.mode) params.mode = options.mode;
    if (options?.confirm_site_replace) params.confirm_site_replace = true;
    if (options?.confirm_prune) params.confirm_prune = true;
    if (options?.strip) params.strip = options.strip;
    if (options?.publish) params.publish = true;
    return this.client.post<Record<string, unknown>>(`/hosting/buckets/${bucketId}/import-zip`, form, {
      params,
      skipBatching: true,
      skipCache: true,
      signal: options?.signal,
    });
  }

  private async importZipResumable(
    projectId: number,
    bucketId: string,
    file: File,
    options?: {
      signal?: AbortSignal;
      onProgress?: (uploaded: number, total: number) => void;
      mode?: 'merge' | 'replace';
      confirm_site_replace?: boolean;
      confirm_prune?: boolean;
      strip?: 'auto' | 'off';
      publish?: boolean;
    },
  ): Promise<APIResponse<HostingImportArchiveResponse>> {
    const cfg = this.client.getConfig();
    const apiOrigin = (cfg.apiBase || cfg.baseUrl || '')
      .replace(/\/+$/, '')
      .replace(/\/api\/?$/, '');
    const headers = await this.client.alignSessionThenBuildHeaders(
      {},
      `/hosting/buckets/${bucketId}/import-zip`,
    );
    const opId = buildHostingZipOpId(projectId, bucketId, file);
    const result = await runResumableUpload(
      {
        opId,
        mime: file.type || 'application/zip',
        name: file.name || 'site.zip',
        source: blobChunkSource(file),
        target: {
          target: 'hosting',
          projectId,
          bucketId,
          hostingMode: options?.mode ?? 'merge',
          hostingStrip: options?.strip ?? 'auto',
          hostingPublish: options?.publish,
          hostingConfirmReplace: options?.confirm_site_replace,
          hostingConfirmPrune: options?.confirm_prune,
        },
      },
      {
        baseUrl: apiOrigin,
        authHeader: headers.Authorization,
        headers,
        signal: options?.signal,
        onProgress: options?.onProgress,
      },
    );
    const payload = result.response;
    const jobRaw = payload.job_id;
    const jobId =
      typeof jobRaw === 'string' && jobRaw.trim()
        ? jobRaw.trim()
        : jobRaw != null
          ? String(jobRaw).trim() || undefined
          : undefined;
    return {
      data: {
        files_written: Number(payload.files_written ?? 0),
        bytes: payload.bytes != null ? Number(payload.bytes) : undefined,
        job_id: jobId ?? null,
        live_changed:
          typeof payload.live_changed === 'boolean' ? payload.live_changed : undefined,
        kind: typeof payload.kind === 'string' ? payload.kind : undefined,
      },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { method: 'PATCH', url: `/api/files/resumable/${opId}` },
      duration: result.elapsedMs,
      timestamp: Date.now(),
    };
  }

  buildSite(
    projectId: number,
    body: {
      bucket_id?: string;
      bucket_name?: string;
      profile?: string;
      async?: boolean;
      publish?: boolean;
      target?: 'dev' | 'prod';
      force?: boolean;
    },
  ) {
    return mcpHostingStep<{
      ok: boolean;
      job_id?: string;
      status?: string;
      result?: Record<string, unknown>;
    }>(this.client, 'hosting.site.build', { project_id: projectId, ...body });
  }

  getBuildStatus(jobId: string, projectId?: number) {
    const params: Record<string, unknown> = { job_id: jobId };
    if (projectId != null && projectId > 0) {
      params.project_id = projectId;
    }
    return mcpHostingStep<{
      ok: boolean;
      job?: Record<string, unknown>;
      worker_liveness?: Record<string, unknown>;
      worker_absent?: boolean;
      worker_lock_present?: boolean;
      poll_backoff_ms?: number;
    }>(this.client, 'hosting.site.build_status', params);
  }
}
