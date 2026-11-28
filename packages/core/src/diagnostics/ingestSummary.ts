/** Compact report→WG ingest wire (`ingest_summary_v1`). */

export const INGEST_SUMMARY_SCHEMA = 'ingest_summary_v1' as const;

export interface IngestSummaryV1 {
  schema: typeof INGEST_SUMMARY_SCHEMA;
  ingested?: number;
  node_ids?: string[];
  revision?: number;
  content_hash?: string;
  skipped_s3?: string[];
  links?: Array<Record<string, string>>;
  error?: string;
  recovery?: Record<string, unknown>;
  bytes_estimate?: number;
  message?: string;
}

export function isIngestSummaryV1(value: unknown): value is IngestSummaryV1 {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as IngestSummaryV1).schema === INGEST_SUMMARY_SCHEMA
  );
}