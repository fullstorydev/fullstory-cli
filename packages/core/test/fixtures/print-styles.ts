// Run by style.test.ts in a child process, so color support is decided from its own env.
import { style } from '../../src/style.ts';

const before = style.accent('x');
// What launch does for --no-color, after the kit is loaded.
process.env.NO_COLOR = '1';
delete process.env.FORCE_COLOR;
process.stdout.write(`${before}|${style.accent('x')}`);
