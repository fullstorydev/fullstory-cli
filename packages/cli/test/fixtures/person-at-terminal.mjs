// Preloaded with --import: stdin and stdout claim to be a terminal, as for a person typing.
process.stdin.isTTY = true;
process.stdout.isTTY = true;
process.stdout.columns = 80;
process.stdout.getWindowSize = () => [80, 24];
// Prompts switch the terminal to raw mode, which a pipe can't do.
process.stdin.setRawMode = () => process.stdin;
