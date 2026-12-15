import type { Listener, OutputStream, ProcessEnv } from '../../src/launcher/lifecycle.ts';

export class FakeStream implements OutputStream {
  chunks: string[] = [];
  isTTY?: boolean;
  /** While true, write callbacks wait, like a slow reader that hasn't taken the data yet. */
  hold = false;
  private pending: Array<() => void> = [];
  private errorListeners: Array<(error: NodeJS.ErrnoException) => void> = [];

  write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
    const done = (typeof encoding === 'function' ? encoding : callback) as (() => void) | undefined;
    if (chunk) this.chunks.push(String(chunk));
    if (done) {
      if (this.hold) this.pending.push(done);
      else queueMicrotask(done);
    }
    return true;
  }) as OutputStream['write'];

  on(_event: 'error', listener: (error: NodeJS.ErrnoException) => void) {
    this.errorListeners.push(listener);
  }
  removeAllListeners() {
    this.errorListeners = [];
  }
  fail(error: NodeJS.ErrnoException) {
    for (const listener of this.errorListeners) listener(error);
  }
  release() {
    this.hold = false;
    for (const done of this.pending.splice(0)) done();
  }
  get text() {
    return this.chunks.join('');
  }
}

export class FakeProcess implements ProcessEnv {
  stdout = new FakeStream();
  stderr = new FakeStream();
  exitCode: number | string | null | undefined;
  exited: number | string | null | undefined | 'never';
  private listeners = new Map<string, Listener[]>();

  constructor() {
    this.exited = 'never';
  }
  exit = ((code?: number | string | null) => {
    this.exited = code;
  }) as ProcessEnv['exit'];
  on(event: string, listener: Listener) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }
  listenerCount(event: string) {
    return this.listeners.get(event)?.length ?? 0;
  }
  emit(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
  get events() {
    return [...this.listeners.keys()];
  }
}

export const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
