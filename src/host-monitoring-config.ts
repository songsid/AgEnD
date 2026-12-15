/** Host monitoring configuration. No I/O, providers, timers, workers or stores are created by reading them. */
export interface HostMonitoringConfig { enabled: boolean; agent_footprint: boolean; wsl_drive?: string }
// S-207 changes this only when the actual Host health page is available.
export const HOST_MONITORING_PAGE_AVAILABLE = true;
export const HOST_MONITORING_KEYS = ['enabled', 'agent_footprint'] as const;
export function monitoringProblem(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'must be a mapping';
  for (const [key, setting] of Object.entries(value)) {
    if (key === 'wsl_drive') { if (typeof setting !== 'string' || !/^(?:[A-Z])?$/.test(setting)) return 'wsl_drive must be an uppercase drive letter or empty for automatic'; continue; }
    if (!(HOST_MONITORING_KEYS as readonly string[]).includes(key)) return `unknown key: ${key}`;
    if (typeof setting !== 'boolean') return `${key} must be a boolean`;
  }
  return null;
}
export function monitoringConfig(value?: unknown): HostMonitoringConfig {
  if (value !== undefined) { const problem = monitoringProblem(value); if (problem) throw new Error(`monitoring: ${problem}`); }
  const v = value as Partial<HostMonitoringConfig> | undefined;
  // Persist only the beta.16-compatible booleans. wsl_drive is accepted solely for legacy migration / Settings input.
  // A saved false may be an explicit opt-out or a default pinned by an older Fleet. Honor both.
  return { enabled: v?.enabled ?? true, agent_footprint: v?.agent_footprint === true };
}
export function parseMonitoringSettings(body: unknown): { patch: Partial<HostMonitoringConfig>; suggestion?: 'enable' | 'dismiss' } | { error: string } {
  // Actions are mutually exclusive with edits and never become YAML keys.
  if (body && typeof body === 'object' && Object.keys(body).length === 1 && Object.hasOwn(body, 'suggestion')) {
    const { suggestion } = body as { suggestion: unknown };
    if (suggestion === 'enable' || suggestion === 'dismiss') return { suggestion, patch: suggestion === 'enable' ? {enabled:true} : {} };
  }
  if (monitoringProblem(body) || !Object.keys(body as object).length) return { error: 'invalid_monitoring_settings' };
  return { patch: { ...body as Partial<HostMonitoringConfig> } };
}
