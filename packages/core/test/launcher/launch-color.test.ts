import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { launchCLI } from '../../src/launcher/launch.ts';
import { FakeProcess } from './fake-process.ts';

// The color settings live on the real process.env, because Node's styleText reads them there.
const saved = { NO_COLOR: process.env.NO_COLOR, FORCE_COLOR: process.env.FORCE_COLOR };

function restore(name: keyof typeof saved): void {
  if (saved[name] === undefined) delete process.env[name];
  else process.env[name] = saved[name];
}

let uninstall: (() => void) | undefined;
beforeEach(() => {
  delete process.env.NO_COLOR;
  delete process.env.FORCE_COLOR;
});
afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  restore('NO_COLOR');
  restore('FORCE_COLOR');
});

async function launch(argv: string[]): Promise<void> {
  uninstall = await launchCLI({
    moduleURL: 'file:///bin/run.js',
    argv,
    env: new FakeProcess(),
    run: async () => {},
  });
}

describe('launchCLI color', () => {
  it('sets NO_COLOR and drops FORCE_COLOR for --no-color', async () => {
    process.env.FORCE_COLOR = '1';
    await launch(['sessions', 'list', '--no-color']);
    expect(process.env.NO_COLOR).toBe('1');
    expect(process.env.FORCE_COLOR).toBeUndefined();
  });

  it('drops FORCE_COLOR when NO_COLOR is already set', async () => {
    process.env.NO_COLOR = '1';
    process.env.FORCE_COLOR = '1';
    await launch(['sessions', 'list']);
    expect(process.env.FORCE_COLOR).toBeUndefined();
  });

  it('treats an empty NO_COLOR as unset, so FORCE_COLOR stays', async () => {
    process.env.NO_COLOR = '';
    process.env.FORCE_COLOR = '1';
    await launch(['sessions', 'list']);
    expect(process.env.FORCE_COLOR).toBe('1');
  });

  it('leaves the color settings alone otherwise', async () => {
    process.env.FORCE_COLOR = '1';
    await launch(['sessions', 'list']);
    expect(process.env.NO_COLOR).toBeUndefined();
    expect(process.env.FORCE_COLOR).toBe('1');
  });
});
