// Preloaded with --import: a command sets exit code 4 itself, prints 1 MB, and a stray rejection
// arrives while that output is still draining.
process.exitCode = 4;
process.stdout.write('z'.repeat(1_000_000));
setTimeout(() => Promise.reject(new Error('late failure')), 100);
setTimeout(() => {}, 5_000);
