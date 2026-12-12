// Writes docs/commands.md. oclif wraps text to COLUMNS, so pin it: CI and every shell then write the same file.
import { execFileSync } from 'node:child_process';

execFileSync('pnpm', ['--filter', '@fullstory/cli', 'run', 'docs:generate'], {
  stdio: 'inherit',
  env: { ...process.env, COLUMNS: '120' },
});
