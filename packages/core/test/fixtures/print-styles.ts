// Run by style.test.ts in a child process, so color support is decided from its own env.
import { style } from '../../src/style.ts';

process.stdout.write(style.accent('x'));
