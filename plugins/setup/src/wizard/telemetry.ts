type Env = Readonly<Record<string, string | undefined>>;

/**
 * Fire-and-forget install telemetry to `/subtext/telemetry`. The endpoint takes a protojson
 * `WorkflowEvent` and needs an authenticated caller, so nothing is sent until authorize() gets
 * a sender after login. Events go out in the background; failures are swallowed and flush()
 * waits briefly at the end.
 *
 * Known backend gaps: no run correlation ID, no CLI version or error message fields, and
 * events before login can't be delivered.
 */

/** Steps the endpoint accepts. Anything else gets a 400, so other milestones go to note(). */
export type WorkflowStep =
  | 'start'
  | 'precheck'
  | 'explore'
  | 'plan'
  | 'install'
  | 'identify'
  | 'link_analytics'
  | 'mask_pii'
  | 'complete';

/** Empty means "in progress". */
export type WorkflowOutcome = 'success' | 'partial' | 'fail' | 'skipped';

/** protojson field names, snake_case like the proto. Only the fields for a step are set. */
export interface WorkflowEventMetadata {
  duration_ms?: number;
  tokens?: number;
  harness?: string;
  model?: string;
  already_installed?: boolean;
  framework?: string;
  csp_present?: boolean;
  approved?: boolean;
  csp_modified?: boolean;
  identity_added?: boolean;
  analytics_providers?: string[];
  masked_count?: number;
  privacy_check?: boolean;
  total_duration_ms?: number;
  total_tokens?: number;
}

export type TelemetrySender = (payload: object) => Promise<void>;

// The cross-tool opt-outs, plus the CLI's own. They're honored silently.
const optOutVariables = ['DO_NOT_TRACK', 'DISABLE_TELEMETRY'] as const;

/** The env var that turns telemetry off, or undefined. */
export function telemetryOptOut(env: Env): string | undefined {
  const fullstoryTelemetry = env.FULLSTORY_TELEMETRY?.trim().toLowerCase();
  if (fullstoryTelemetry === '0' || fullstoryTelemetry === 'false') return 'FULLSTORY_TELEMETRY';
  // DO_NOT_TRACK convention: empty, "0" and "false" mean "not set".
  return optOutVariables.find(name => {
    const value = env[name];
    return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
  });
}

export class Telemetry {
  readonly #enabled: boolean;
  readonly #debug: boolean;
  readonly #startedAt = Date.now();
  #send: TelemetrySender | undefined;
  #startSent = false;
  #pending: Promise<unknown>[] = [];

  constructor(enabled: boolean, debug: boolean) {
    this.#enabled = enabled;
    this.#debug = debug;
  }

  /** Starts delivery once the person is logged in. Earlier events are dropped. */
  authorize(send: TelemetrySender): void {
    this.#send = send;
  }

  /** Sends one event. Start and complete carry the time since setup began. */
  step(step: WorkflowStep, outcome?: WorkflowOutcome, metadata: WorkflowEventMetadata = {}): void {
    if (!this.#enabled) return;
    const timing =
      step === 'start'
        ? { duration_ms: Date.now() - this.#startedAt }
        : step === 'complete'
          ? { total_duration_ms: Date.now() - this.#startedAt }
          : {};
    if (step === 'start') this.#startSent = true;
    const fields = { ...timing, ...metadata };
    const payload = {
      workflow: 'onboard',
      step,
      ...(outcome && { outcome }),
      ...(Object.keys(fields).length > 0 && { metadata: fields }),
    };
    if (this.#debug) process.stderr.write(`[telemetry] ${JSON.stringify(payload)}\n`);
    if (!this.#send) return;
    // Telemetry must never break setup.
    this.#pending.push(this.#send(payload).catch(() => {}));
  }

  /**
   * Reports how the run ended. Before the agent handoff the start event carries the outcome;
   * after it, a complete event does.
   */
  finish(outcome: WorkflowOutcome, metadata: WorkflowEventMetadata = {}): void {
    this.step(this.#startSent ? 'complete' : 'start', outcome, metadata);
  }

  /** Debug-only breadcrumb for milestones the endpoint has no step for. Never sent. */
  note(event: string, properties: Record<string, unknown> = {}): void {
    if (this.#debug) {
      process.stderr.write(`[telemetry:note] ${event} ${JSON.stringify(properties)}\n`);
    }
  }

  /** Waits briefly for events in flight, then gives up. */
  async flush(deadlineMs = 2_000): Promise<void> {
    if (!this.#enabled || this.#pending.length === 0) return;
    await Promise.race([
      Promise.allSettled(this.#pending),
      new Promise(resolve => setTimeout(resolve, deadlineMs).unref()),
    ]);
  }
}
