// Preloaded with --import: 3 MB of output in many small writes during a successful command.
for (let line = 0; line < 30_000; line++) process.stdout.write(`${'y'.repeat(99)}\n`);
