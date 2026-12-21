// Preloaded with --import after person-at-terminal.ts: stderr claims to be a terminal too, so the
// banner shows. FAKE_COLUMNS sets its width.
process.stderr.isTTY = true;
process.stderr.columns = Number(process.env.FAKE_COLUMNS ?? 120);
process.stderr.rows = 24;
process.stderr.getWindowSize = () => [process.stderr.columns, 24];
