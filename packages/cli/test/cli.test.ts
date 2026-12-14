import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const bin = fileURLToPath(new URL('../bin/run.js', import.meta.url));

function fullstory(...args: string[]) {
  return spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
}

describe('fullstory', () => {
  it('lists every plugin topic in the root help', () => {
    const result = fullstory('--help');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('setup');
    expect(result.stdout).toContain('analytics');
    expect(result.stdout).toContain('sessions');
  });

  it.each([['setup'], ['analytics', 'metrics', 'compute', 'm-123'], ['sessions', 'list']])(
    'placeholder "%s" exits 1 until it is implemented',
    (...args) => {
      const result = fullstory(...args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('not implemented yet');
    },
  );

  it('takes -h for help and -v for the version', () => {
    expect(fullstory('-h').stdout).toContain('USAGE');
    expect(fullstory('-v').stdout).toMatch(/^@fullstory\/cli\/\d/);
  });

  it('exits 0 when the reader closes the pipe early', async () => {
    const child = spawn(process.execPath, [bin, '--help']);
    child.stdout.destroy();
    let stderr = '';
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    const status = await new Promise(resolve => child.on('close', resolve));
    expect(status).toBe(0);
    expect(stderr).toBe('');
  });

  it('rejects a missing metric ID as a usage error', () => {
    const result = fullstory('analytics', 'metrics', 'compute');
    expect(result.status).toBe(2);
  });
});
