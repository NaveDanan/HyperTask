/** Initial 1.2 calibration preserves the existing 20,000-character bot result ceiling. */
export function hyperAgentOutputLimit(tool: string, calibration = 1.2) {
  const [tokens, ceiling] = tool === 'app_read' || tool === 'app_upload_read' ? [16_000, 60_000]
    : tool === 'app_check' ? [3_000, 12_000]
    : /outlook_.*(?:message|mail)/.test(tool) ? [4_000, 16_000]
    : /jira_search|read_document/.test(tool) ? [8_000, 32_000] : [6_000, 20_000];
  return Math.floor(Math.min(ceiling!, tokens! * 4 / Math.max(0.8, calibration)));
}
export const HYPER_AGENT_CALLS_PER_STEP = 16;
export const HYPER_AGENT_MAX_OUTPUT = 32_000;
export const HYPER_AGENT_MIN_OUTPUT = 1_024;
