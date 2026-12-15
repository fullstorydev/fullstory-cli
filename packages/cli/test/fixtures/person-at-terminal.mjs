// Preloaded with --import: stdin and stdout claim to be a terminal, as for a person typing.
process.stdin.isTTY = true;
process.stdout.isTTY = true;
process.stdout.columns = 80;
process.stdout.getWindowSize = () => [80, 24];
