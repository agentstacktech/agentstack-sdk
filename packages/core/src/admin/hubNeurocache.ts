/**
 * NeuroCache / Scale admin hub DTOs — mirror shared diagnostics BFFs.
 * Genetic tag: `frontend.admin.scale_hub.gen1`
 */

/** Runtime marker for non-empty Rollup subpath (`import type` consumers). */
export const ADMIN_HUB_NEUROCACHE_GENE = 'frontend.admin.scale_hub.gen1' as const;

export interface NamespaceMemoryDetail {
  entries: number;
  bytes: number;
  evictions: number;
}

export interface GeneTagMemoryRow {
  tag: string;
  bytes: number;
}

export interface McpCatalogDeltaCounters {
  hit?: number;
  miss?: number;
  fallback_revision_unknown?: number;
}

export interface NeuroCacheCoherenceMetrics {
  coalesce_urgent_total?: number;
  readback_ok_total?: number;
  readback_mismatch_total?: number;
  protein_flush_immediate_warn_total?: number;
  confirm_latency_ms_p50?: number;
  protein_flush_ms_p95?: number;
  [key: string]: number | undefined;
}

export interface NeuroCacheStats {
  total_entries: number;
  total_bytes: number;
  hot_budget_bytes?: number;
  hot_used_bytes?: number;
  hot_headroom_bytes?: number;
  cold_budget_bytes?: number;
  cold_used_bytes?: number;
  cold_headroom_bytes?: number;
  admission_rejections?: number;
  oversize_skips?: number;
  cgroup_admission_rejections?: number;
  host_memory_limit_bytes?: number | null;
  coherence_metrics?: Record<string, number>;
  gene_tag_scan?: {
    scanned_keys?: number;
    scan_limit?: number;
    truncated?: boolean;
  };
  memory_by_ns: Record<string, NamespaceMemoryDetail>;
  named_hit_rates: Record<string, number>;
  mcp_catalog_delta?: McpCatalogDeltaCounters;
  gene_tag_rows: GeneTagMemoryRow[];
  worker_id?: string;
  as_of?: string | null;
  gtpi?: Record<string, unknown>;
  hot_regions?: {
    protein_hot_region_hit?: number;
    protein_hot_region_miss?: number;
    gene_hot_promote?: number;
  };
  coherence_metrics?: NeuroCacheCoherenceMetrics;
  note?: string;
}

/** Optional MCP/REST leaf write ack (write plane v2). */
export interface CommitReceiptWire {
  status: 'accepted' | 'confirmed';
  op_id: string;
  entity_key: string;
  epoch?: number | null;
  readback_ok?: boolean;
}

export interface EcsSystemHealthRow {
  system_id: string;
  genetic_tag?: string;
  watched_paths?: string[];
  watched_paths_count?: number;
  skip_beacon_session?: number;
}
