import * as prompts from '@clack/prompts';
import type { DetectedAgent } from './agents/types.ts';
import { CancelledError, type SetupAccount } from './options.ts';

/**
 * The Subtext MCP server for the org. The packaged plugin (fullstorydev/subtext) ships the NA
 * endpoint only, so EU orgs add this URL as a raw server. HTTP only, no local process.
 */
export interface SubtextServer {
  eu: boolean;
  url: string;
}

export function subtextServerFor(account: Pick<SetupAccount, 'region' | 'hosts'>): SubtextServer {
  return { eu: account.region === 'eu1', url: account.hosts.subtextMcp };
}

/** Per-agent install steps, following the fullstorydev/subtext README. Agents
 * without a store listing get the manual openskills + MCP-config path. The
 * marketplace plugin is NA-only, EU orgs get the raw EU URL instead. */
function instructions(agentId: string, agentName: string, server: SubtextServer): string {
  const mcpUrl = server.url;
  if (server.eu) {
    switch (agentId) {
      case 'cursor':
        return [
          'This org is in the EU data region. The Subtext marketplace plugin only includes the NA MCP server.',
          'Install the Subtext skills:  npx openskills install fullstorydev/subtext',
          'Then add the EU MCP server in Cursor Settings → MCP:',
          mcpUrl,
        ].join('\n');
      case 'claude-desktop':
        return [
          'This org is in the EU data region. The Subtext plugin only includes the NA MCP server.',
          'In Claude Desktop, open Settings → Connectors → “Add custom connector”',
          `and add the EU MCP server:\n${mcpUrl}`,
        ].join('\n');
      default:
        return [
          'This org is in the EU data region. The Subtext plugin only includes the NA MCP server.',
          'Install the Subtext skills:  npx openskills install fullstorydev/subtext',
          `Then add the EU MCP server to ${agentName}'s MCP settings:\n${mcpUrl}`,
        ].join('\n');
    }
  }

  switch (agentId) {
    case 'cursor':
      return [
        'In Cursor, open the plugin Marketplace panel and install “Subtext”',
        '(or add the fullstorydev/subtext repo as a marketplace).',
      ].join('\n');
    case 'claude-desktop':
      return [
        'In Claude Desktop, open Settings → Connectors → “Add custom connector”',
        `and add the Subtext MCP server:\n${mcpUrl}`,
      ].join('\n');
    default:
      return [
        'Install the Subtext skills:  npx openskills install fullstorydev/subtext',
        `Then add the subtext MCP server to ${agentName}'s MCP settings:\n${mcpUrl}`,
      ].join('\n');
  }
}

/**
 * Walk the user through installing the Subtext plugin in their GUI agent
 * before we hand off. The plugin gives the agent Subtext's skills and MCP
 * tools, including `telemetry-event`, which the handoff prompt's telemetry
 * section relies on. EU orgs skip the marketplace plugin (NA MCP only) and
 * add the EU server by hand. Declining is fine: the install prompt treats a
 * missing tool as "skip telemetry silently".
 */
export async function guidePluginSetup(
  agent: DetectedAgent,
  server: SubtextServer,
  yes: boolean,
): Promise<boolean> {
  const name = agent.definition.name;
  if (server.eu) {
    prompts.log.step(
      `First, add the EU Subtext MCP server in ${name}. The marketplace plugin only includes the NA server.`,
    );
  } else {
    prompts.log.step(
      `First, set up the Subtext plugin in ${name}. It gives the agent Subtext's skills and MCP tools.`,
    );
  }
  prompts.note(instructions(agent.definition.id, name, server), 'Subtext plugin setup');
  // With --yes nobody can confirm, so continue as if the plugin isn't there yet.
  if (yes) return false;
  const done = await prompts.confirm({
    message: server.eu
      ? `Is the EU Subtext MCP server added in ${name}? ("No" continues without it. The install still works.)`
      : `Is the Subtext plugin set up in ${name}? ("No" continues without it. The install still works.)`,
  });
  if (prompts.isCancel(done)) throw new CancelledError();
  if (!done) {
    prompts.log.info(
      server.eu
        ? 'Continuing without the EU MCP server. The agent will skip anything that needs it.'
        : 'Continuing without the plugin. The agent will skip anything that needs it.',
    );
  }
  return done;
}
