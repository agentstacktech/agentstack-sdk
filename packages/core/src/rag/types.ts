/**
 * RAG platform types — mirrors `shared/atoms/rag_manifest.py` + REST `/api/rag/*`.
 * Genetic: `sdk.rag.gen1`
 */

export type RagScope = 'project' | 'user';

export type RagCollectionStats = {
  doc_count?: number;
  chunk_count?: number;
  last_indexed_at?: string | null;
};

export type RagCollectionConfig = {
  embedding_provider?: string;
  tq_bits?: number;
};

export type RagStorageRef = {
  format?: 'rag_sqlite_v1';
  folder_key?: string;
  index_file?: string;
  file_id?: string | null;
  bytes?: number;
  sha256?: string;
  relative_path?: string;
};

/** List response from ``GET /api/rag/collections`` (v12 quota parity). */
export type RagCollectionListResponse = {
  success?: boolean;
  collections?: RagCollection[];
  collections_count?: number;
  collections_ready?: number;
  collections_pending?: number;
  quota_used?: number;
  quota_reserved?: number;
  quota_committed?: number;
  quota_limit?: number | null;
};

/** Thin collection row from list/create endpoints. */
export type RagCollection = {
  uuid: string;
  id?: string;
  collection_uuid?: string;
  project_id: number;
  dna_user_id?: number;
  name: string;
  description?: string;
  scope?: RagScope;
  config?: RagCollectionConfig;
  stats?: RagCollectionStats;
  storage_ref?: RagStorageRef;
  created_at?: string;
  /** Manifest lifecycle (creating | ready | deleting | failed). */
  lifecycle_state?: string;
  /** List/get wire state after stuck-creating reconcile (creating | failed | deleting | ready). */
  lifecycle_wire_state?: string;
  error_code?: string;
  retryable?: boolean;
};

export type RagCellManifest = {
  schema_version?: 1;
  collections?: Record<string, RagCollectionManifest>;
  memory_ref?: RagStorageRef | null;
};

export type RagCollectionManifest = {
  id: string;
  name: string;
  scope?: RagScope;
  description?: string;
  storage_ref: RagStorageRef;
  stats?: RagCollectionStats;
  config?: RagCollectionConfig;
  created_at?: string | null;
};

export type RagErrorCode =
  | 'rag_embed_quota'
  | 'rag_embed_rate_limit'
  | 'rag_embed_auth'
  | 'rag_embed_failed'
  | 'rag_batch_all_failed'
  | 'rate_limit_exceeded';

export type RagHealthSnapshot = {
  success?: boolean;
  persistence_mode?: string;
  cell_sqlite?: boolean;
  backup_fallback?: boolean;
  project_id?: number;
  collections_count?: number;
  total_chunks?: number;
  total_chunks_status?: 'verified' | 'manifest_unverified' | 'partial_unknown' | 'unknown' | string;
  chunk_counts_unknown_collections?: number;
  collection_limit_reached?: boolean;
  chunk_count_integrity_issues?: number;
  collections?: Array<{
    collection_id?: string;
    name?: string;
    chunk_count?: number | null;
    manifest_chunk_count?: number | null;
    chunk_count_source?: 'storage_sqlite' | 'manifest' | 'unknown' | string;
    chunk_count_status?: 'verified' | 'manifest_unverified' | 'unknown' | string;
    manifest_chunk_count_mismatch?: boolean | null;
  }>;
  integrity_check_status?: 'not_requested' | 'not_applicable' | 'complete' | string;
  integrity_issues?: number | null;
  historical_failure_count?: number;
  historical_failure_scope?: string;
  platform_historical_failure_count?: number;
  queue_stats_scope?: 'not_included' | 'platform' | string;
  embedding_credentials_ready?: boolean | null;
  embedding_quota_ok?: boolean | null;
  embedding_provider?: string | null;
  embed_circuit_state?: string | null;
  embed_last_error_code?: string | null;
  embed_last_probe_at?: string | null;
  health_status?: 'healthy' | 'degraded' | 'unknown' | string;
  index_integrity?: Array<{
    collection_id?: string;
    name?: string;
    chunk_count?: number | null;
    manifest_sha256?: string | null;
    sha256_ok?: boolean | null;
    manifest_chunk_count?: number | null;
    chunk_count_source?: 'storage_sqlite' | 'manifest' | 'unknown' | string;
    chunk_count_status?: 'verified' | 'manifest_unverified' | 'unknown' | string;
    manifest_chunk_count_mismatch?: boolean | null;
  }>;
  ingest_queue?: Record<string, number>;
  delete_queue?: Record<string, number>;
  queue_stats_available?: boolean;
  queue_health?: {
    scope?: 'platform' | string;
    available?: boolean;
    ingest_available?: boolean;
    delete_available?: boolean;
    ingest_error_code?: string | null;
    delete_error_code?: string | null;
    ingest_queued?: number | null;
    ingest_running?: number | null;
    delete_queued?: number | null;
    delete_running?: number | null;
    terminal_total?: number | null;
  };
};

export type RagIngestJobStatus = {
  success?: boolean;
  job_id?: string;
  status?: 'pending' | 'reserved' | 'done' | 'failed' | 'deduped' | string;
  queue?: string;
  project_id?: number;
  collection_id?: string;
  attempts?: number;
  max_attempts?: number;
  last_error?: string | null;
  done?: boolean;
};

export type RagSearchHit = {
  doc_id?: string;
  text?: string;
  score?: number;
  metadata?: Record<string, unknown>;
  source_doc_id?: string;
  chunk_index?: number;
};

export type RagChunk = {
  uuid?: string;
  doc_id: string;
  text: string;
  chunk_index: number;
  source_doc_id?: string;
  metadata?: Record<string, unknown>;
  content_hash?: string;
  vector_compressed?: string;
};

export type RagMemoryTurn = {
  role?: string;
  content?: string;
  turn_index?: number;
  session_id?: string;
  [key: string]: unknown;
};

export type RagBatchIngestResult = {
  success?: boolean;
  queued?: boolean;
  job_ids?: string[];
  ingested?: number;
  errors?: unknown[];
};

export type RagRequestOpts = {
  homeProjectId?: number;
  signal?: AbortSignal;
  skipCache?: boolean;
};
