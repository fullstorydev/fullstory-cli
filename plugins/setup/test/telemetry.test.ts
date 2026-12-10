import { describe, expect, it, vi } from 'vitest';
import { Telemetry, telemetryOptOut } from '../src/wizard/telemetry.ts';

describe('telemetryOptOut', () => {
  it('is undefined when nothing opts out', () => {
    expect(telemetryOptOut({})).toBeUndefined();
  });

  it.each([
    [{ FULLSTORY_TELEMETRY: '0' }, 'FULLSTORY_TELEMETRY'],
    [{ FULLSTORY_TELEMETRY: 'false' }, 'FULLSTORY_TELEMETRY'],
    [{ DO_NOT_TRACK: '1' }, 'DO_NOT_TRACK'],
    [{ DO_NOT_TRACK: 'true' }, 'DO_NOT_TRACK'],
    [{ DISABLE_TELEMETRY: 'yes' }, 'DISABLE_TELEMETRY'],
  ])('honors %o', (env, expected) => {
    expect(telemetryOptOut(env)).toBe(expected);
  });

  it.each([
    { DO_NOT_TRACK: '' },
    { DO_NOT_TRACK: '0' },
    { DO_NOT_TRACK: 'false' },
    { FULLSTORY_TELEMETRY: '1' },
  ])('treats %o as not set', env => {
    expect(telemetryOptOut(env)).toBeUndefined();
  });
});

describe('Telemetry', () => {
  it('sends nothing before authorize', async () => {
    const send = vi.fn(async () => {});
    const telemetry = new Telemetry(true, false);
    telemetry.step('precheck', 'success');
    telemetry.authorize(send);
    telemetry.step('install', 'success');
    await telemetry.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ workflow: 'onboard', step: 'install', outcome: 'success' });
  });

  it('sends nothing when disabled', async () => {
    const send = vi.fn(async () => {});
    const telemetry = new Telemetry(false, false);
    telemetry.authorize(send);
    telemetry.step('start');
    telemetry.finish('success');
    await telemetry.flush();
    expect(send).not.toHaveBeenCalled();
  });

  it('reports the outcome on start before the handoff and on complete after it', async () => {
    const send = vi.fn(async (_payload: object) => {});
    const early = new Telemetry(true, false);
    early.authorize(send);
    early.finish('skipped');
    expect(send.mock.calls[0]?.[0]).toMatchObject({ step: 'start', outcome: 'skipped' });

    const late = new Telemetry(true, false);
    late.authorize(send);
    late.step('start');
    late.finish('success');
    expect(send.mock.calls[2]?.[0]).toMatchObject({ step: 'complete', outcome: 'success' });
  });

  it('swallows send failures', async () => {
    const telemetry = new Telemetry(true, false);
    telemetry.authorize(async () => {
      throw new Error('offline');
    });
    telemetry.step('start');
    await expect(telemetry.flush()).resolves.toBeUndefined();
  });
});
