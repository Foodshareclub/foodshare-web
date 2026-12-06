/**
 * Metrics Types
 *
 * Web vitals + aggregate response shapes.
 * Extracted from `api-v1-metrics/index.ts` — no changes.
 */

export interface WebVitalsSummary {
  metric_name: string;
  sample_count: number;
  p50: number;
  p75: number;
  p95: number;
  good_pct: number;
  needs_improvement_pct: number;
  poor_pct: number;
}

export interface MetricsResponse {
  webVitals: WebVitalsSummary[];
  /**
   * Null means the client-reported request source is unavailable (no rows in
   * the last 24h or a failed read). A numeric zero here is a measured window.
   */
  errorRate: {
    last5Min: number | null;
    last1Hour: number | null;
    last24Hours: number | null;
  };
  requestCount: {
    last5Min: number | null;
    last1Hour: number | null;
    last24Hours: number | null;
  };
  /** False when `errorRate` and `requestCount` are null rather than measured. */
  requestMetricsAvailable: boolean;
  /** Null means the profile read failed; 0 is a measured empty window. */
  activeUsers: {
    last5Min: number | null;
    last1Hour: number | null;
    last24Hours: number | null;
  };
  timestamp: string;
}

/** Flat stat bundle fed to the Prometheus renderer. */
export interface MetricsStats {
  errorRate5m: number;
  errorRate1h: number;
  errorRate24h: number;
  activeUsers5m: number;
  activeUsers1h: number;
  activeUsers24h: number;
  requestCount5m: number;
  requestCount1h: number;
  requestCount24h: number;
  requestMetricsAvailable: boolean;
  activeUsersAvailable: boolean;
}
