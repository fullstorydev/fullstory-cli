/** Fullstory hosts setup talks to or writes into the app, all derived from the API URL. */
export interface SetupHosts {
  api: string;
  /** Signed-in app, for links people open. */
  app: string;
  /** Capture hosts baked into the snippet. */
  capture: { host: string; script: string };
  /** Subtext MCP server added to coding agents. */
  subtextMcp: string;
  telemetry: string;
  firstEvent: string;
}

/** Public Subtext MCP URLs, so entries this plugin wrote in either region are recognized. */
export const publicSubtextMcpUrls = [
  'https://api.fullstory.com/mcp/subtext',
  'https://api.eu1.fullstory.com/mcp/subtext',
];

/**
 * `https://api.<domain>` maps to `https://app.<domain>` and the capture host `<domain>`, so
 * production, EU and internal environments set through FULLSTORY_API_URL all work.
 */
export function hostsFor(apiUrl: string): SetupHosts {
  const url = new URL(apiUrl);
  const api = url.origin;
  const domain = url.host.startsWith('api.') ? url.host.slice('api.'.length) : url.host;
  const app = url.host.startsWith('api.') ? `${url.protocol}//app.${domain}` : api;
  return {
    api,
    app,
    capture: { host: domain, script: `edge.${domain}/s/fs.js` },
    subtextMcp: `${api}/mcp/subtext`,
    telemetry: `${api}/subtext/telemetry`,
    firstEvent: `${api}/subtext/install/first-event`,
  };
}
