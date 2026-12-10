import {
  asArray,
  asNumber,
  asObject,
  asString,
  compact,
  defineCapability,
} from '@fullstory/cli-core';
import type { TimeRange } from './shared.ts';

// The output types below are the `--json` contract.

export interface SegmentSummary {
  id: string;
  url?: string;
  name?: string;
  description?: string;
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
  id?: string | undefined;
  search?: string | undefined;
  mine?: boolean | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/** Finds saved segments by ID, by name, or the ones you created. */
export const listSegments = defineCapability<ListSegments, SegmentList>({
  id: 'analytics.segments.list',
  serves: 'mcp',
  readOnly: true,
  mcp: async (query, mcp) => {
    const { structured } = await mcp.callTool('get_segment', {
      ...(query.id && { id: query.id }),
      ...(query.search && { regex: query.search }),
      ...(query.mine && { owned: true }),
      ...(query.limit !== undefined && { limit: query.limit }),
      ...(query.offset !== undefined && { offset: query.offset }),
    });
    return fromGetSegmentTool(structured);
  },
});

export function fromGetSegmentTool(structured: unknown): SegmentList {
  const output = asObject(structured);
  const segments = asArray(output.segments).map(entry => {
    const segment = asObject(entry);
    return compact({
      id: asString(segment.segment_id) ?? '',
      url: asString(segment.segment_url),
      name: asString(segment.name),
      description: asString(segment.description) ?? asString(segment.segment_description)?.trim(),
      created_by: asString(segment.created_by),
      created_at: asString(segment.created_at),
      updated_by: asString(segment.last_updated_by),
      updated_at: asString(segment.last_updated_at),
      starred: typeof segment.starred === 'boolean' ? segment.starred : undefined,
    }) as SegmentSummary;
  });
  return { segments, total: asNumber(output.total_matched) ?? segments.length };
}

export interface CreateSegment {
  question: string;
  name?: string;
  description?: string;
  timeRange?: TimeRange;
}

export interface CreatedSegment {
  id: string;
  url?: string;
  name?: string;
  description?: string;
}

// The builder runs a model and can take a while.
const builderTimeoutMs = 180_000;

/** Builds and saves a segment from a plain language description of who to match. */
export const createSegment = defineCapability<CreateSegment, CreatedSegment>({
  id: 'analytics.segments.create',
  serves: 'mcp',
  readOnly: false,
  mcp: async (input, mcp) => {
    const { structured } = await mcp.callTool(
      'build_segment',
      {
        query: input.question,
        ...(input.name && { name: input.name }),
        ...(input.description && { description: input.description }),
        ...(input.timeRange?.from && {
          start_date: input.timeRange.from,
          end_date: input.timeRange.to,
        }),
      },
      { timeoutMs: builderTimeoutMs },
    );
    const output = asObject(structured);
    return compact({
      id: asString(output.segment_id) ?? '',
      url: asString(output.segment_url),
      name: asString(output.segment_name),
      description: asString(output.segment_description),
    }) as CreatedSegment;
  },
});
