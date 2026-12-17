// Preloaded with --import: stdin and stdout claim to be a terminal, as for a person typing.
process.stdin.isTTY = true;
process.stdout.isTTY = true;
process.stdout.columns = 80;
process.stdout.getWindowSize = () => [80, 24];
// Prompts switch the terminal to raw mode, which a pipe can't do.
process.stdin.setRawMode = () => process.stdin;

// Color support as a real terminal reports it, so NO_COLOR and TERM apply.
import { WriteStream } from 'node:tty';

process.stdout.getColorDepth = WriteStream.prototype.getColorDepth;
process.stdout.hasColors = WriteStream.prototype.hasColors;
// Test runs set NO_COLOR; KEEP_COLOR=1 drops it to see what the terminal would show.
if (process.env.KEEP_COLOR) delete process.env.NO_COLOR;
