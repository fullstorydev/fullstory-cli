import {
  asArray,
  asNumber,
  asObject,
  asString,
  compact,
  defineCapability,
  ExitCode,
  FullstoryError,
  type McpTransport,
  withToolFallback,
} from '@fullstory/cli-core';
import {
  findSaved,
  type Issue,
  invalidSpec,
  mcpTimeRanges,
  type TimeRange,
  toolIssues,
  unsupported,
  withSearch,
} from './shared.ts';

// The output types below are the `--json` contract: the v2 MCP tool output, or that shape mapped
// from a v1 tool. See metrics.ts.

export interface SegmentSummary {
  segment_id: string;
  segment_url?: string;
  name?: string;
  /** Text a person saved with the segment. */
  description?: string;
  /** Who the segment matches, written by Fullstory from its definition. */
  summary?: string;
  created_by?: string;
  created_at?: string;
  updated_by?: string;
  updated_at?: string;
  starred?: boolean;
}

export interface SegmentList {
  segments: SegmentSummary[];
  /** How many segments matched before limit and offset. */
  total: number;
}

export interface ListSegments {
  search?: string | undefined;
  mine?: boolean | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/** Finds saved segments by name, or the ones you created. No v2 tool lists segments yet. */
export const listSegments = defineCapability<ListSegments, SegmentList>({
  id: 'analytics.segments.list',
  serves: 'mcp',
  readOnly: true,
  mcp: async (query, mcp) =>
    fromGetSegmentTool(await withSearch(query.search, () => callGetSegment(mcp, query))),
});

async function callGetSegment(
  mcp: McpTransport,
  query: ListSegments & { id?: string },
): Promise<unknown> {
  const { structured } = await mcp.callTool('get_segment', {
    ...(query.id && { id: query.id }),
    ...(query.search && { regex: query.search }),
    ...(query.mine && { owned: true }),
    ...(query.limit !== undefined && { limit: query.limit }),
    ...(query.offset !== undefined && { offset: query.offset }),
  });
  return structured;
}

export function fromGetSegmentTool(structured: unknown): SegmentList {
  const output = asObject(structured);
  const segments = asArray(output.segments).map(entry => {
    const segment = asObject(entry);
    return compact({
      segment_id: asString(segment.segment_id) ?? '',
      segment_url: asString(segment.segment_url),
      name: asString(segment.name),
      description: asString(segment.description),
      summary: asString(segment.segment_description)?.trim(),
      created_by: asString(segment.created_by),
      created_at: asString(segment.created_at),
      updated_by: asString(segment.last_updated_by),
      updated_at: asString(segment.last_updated_at),
      starred: typeof segment.starred === 'boolean' ? segment.starred : undefined,
    }) as SegmentSummary;
  });
  return { segments, total: asNumber(output.total_matched) ?? segments.length };
}

/** Who a segment matches: did, user and constraints, as the v2 tools take it. */
export type SegmentFilter = Record<string, unknown>;

export interface SegmentDetails {
  segment_id: string;
  segment_url?: string;
  name?: string;
  /** Text a person saved with the segment. */
  description?: string;
  /** Who the segment matches, written by Fullstory. Only the v1 fallback sends it. */
  summary?: string;
  /** Who the segment matches, in the format create --file takes. */
  filter?: SegmentFilter;
  /** False when the filter can't show all of the segment. issues says what is missing. */
  valid?: boolean;
  issues?: Issue[];
}

/**
 * One saved segment, with its filter. `v2_get_segment` doesn't send the name, description or URL
 * yet. Falls back to `get_segment`, which has no filter, for an org that can't use the v2 tools.
 */
export const getSegment = defineCapability<{ id: string }, SegmentDetails>({
  id: 'analytics.segments.get',
  serves: 'mcp',
  readOnly: true,
  mcp: ({ id }, mcp) =>
    findSaved('segment', id, () =>
      withToolFallback(
        async () => fromV2GetSegment((await mcp.callTool('v2_get_segment', { id })).structured),
        async () => {
          const [segment] = fromGetSegmentTool(await callGetSegment(mcp, { id })).segments;
          return (
            segment &&
            (compact({
              segment_id: segment.segment_id,
              segment_url: segment.segment_url,
              name: segment.name,
              description: segment.description,
              summary: segment.summary,
              ...unsupported('filter'),
            }) as SegmentDetails)
          );
        },
      ),
    ),
});

export function fromV2GetSegment(structured: unknown): SegmentDetails {
  const output = asObject(structured);
  const issues = toolIssues('segment', output.issues);
  return compact({
    segment_id: asString(output.segment_id) ?? '',
    segment_url: asString(output.segment_url),
    name: asString(output.name),
    description: asString(output.description),
    filter: output.filter === undefined ? undefined : asObject(output.filter),
    valid: output.valid === true,
    issues: issues.length > 0 ? issues : undefined,
  }) as SegmentDetails;
}

export interface CreatedSegment {
  segment_id: string;
  segment_url?: string;
}

export interface CreateSegment {
  filter: SegmentFilter;
  name?: string;
  description?: string;
}

/** Saves a segment filter. Nothing runs a model, so it's quick. */
export const createSegment = defineCapability<CreateSegment, CreatedSegment>({
  id: 'analytics.segments.create',
  serves: 'mcp',
  readOnly: false,
  mcp: (input, mcp) =>
    withToolFallback(
      async () => {
        const { structured } = await mcp.callTool('v2_build_segment', {
          filter: input.filter,
          ...(input.name && { name: input.name }),
          ...(input.description && { description: input.description }),
        });
        const output = asObject(structured);
        if (output.valid === false) throw invalidSpec('segment', output.issues);
        return compact({
          segment_id: asString(output.segment_id) ?? '',
          segment_url: asString(output.segment_url),
        }) as CreatedSegment;
      },
      () => {
        throw new FullstoryError("This org can't save a segment from a filter yet.", {
          exitCode: ExitCode.Auth,
          hint: 'Describe who to match in words instead, with fullstory analytics segments create "<who>".',
        });
      },
    ),
});

export interface BuildSegment {
  question: string;
  name?: string;
  description?: string;
  timeRange?: TimeRange;
}

export interface BuiltSegment extends CreatedSegment {
  name?: string;
  description?: string;
}

// The builder runs a model and can take a while.
const builderTimeoutMs = 180_000;

/**
 * Builds and saves a segment that matches who you describe, in plain words. Only MCP runs the
 * model.
 */
export const buildSegment = defineCapability<BuildSegment, BuiltSegment>({
  id: 'analytics.segments.build',
  serves: 'mcp',
  readOnly: false,
  mcp: async (input, mcp) => {
    const { structured } = await mcp.callTool(
      'build_segment',
      {
        query: input.question,
        ...(input.name && { name: input.name }),
        ...(input.description && { description: input.description }),
        ...(input.timeRange?.preset && { time_range: mcpTimeRanges[input.timeRange.preset] }),
        ...(input.timeRange?.from && {
          start_date: input.timeRange.from,
          end_date: input.timeRange.to,
        }),
      },
      { timeoutMs: builderTimeoutMs },
    );
    const output = asObject(structured);
    return compact({
      segment_id: asString(output.segment_id) ?? '',
      segment_url: asString(output.segment_url),
      name: asString(output.segment_name),
      description: asString(output.segment_description),
    }) as BuiltSegment;
  },
});
