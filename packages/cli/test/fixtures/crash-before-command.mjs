// Preloaded with --import: 1 MB goes to stdout and a stray rejection lands before oclif has even
// found the command, so the crash line is written first and output is still draining.
process.stdout.write('z'.repeat(1_000_000));
setTimeout(() => Promise.reject(new Error('early failure')), 5);
setTimeout(() => {}, 5_000);
