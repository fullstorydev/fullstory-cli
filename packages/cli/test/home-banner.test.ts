import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './support/run.ts';

const atTerminal = ['person-at-terminal.ts', 'stderr-terminal.ts'].flatMap(name => [
  '--import',
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)),
]);

let configDir: string;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'fullstory-cli-'));
});

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
});

// The home screen: `fullstory` with no command, for a person at a terminal.
const home = (env: Record<string, string>) =>
  runCli(
    [],
    { FULLSTORY_CONFIG_DIR: configDir, TERM: 'dumb', LC_ALL: 'en_US.UTF-8', ...env },
    '',
    atTerminal,
  );

describe('home screen banner', () => {
  it('draws the banner on stderr above the page', async () => {
    const result = await home({ FAKE_COLUMNS: '120' });
    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/[▀▄█]/);
    expect(result.stdout).toContain('Fullstory CLI');
  });

  it('shows the version line once when no banner fits', async () => {
    const result = await home({ FAKE_COLUMNS: '40' });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.match(/Fullstory CLI/g)).toHaveLength(1);
  });

  it('hides the banner with FULLSTORY_NO_BANNER', async () => {
    const result = await home({ FAKE_COLUMNS: '120', FULLSTORY_NO_BANNER: '1' });
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Fullstory CLI');
  });
});
