// Preloaded with --import: 1 MB on stderr, then a crash nothing awaits.
setTimeout(() => {
  process.stderr.write(`${'e'.repeat(1_000_000)}\n`);
  Promise.reject(new Error('stray failure'));
}, 50);
setTimeout(() => {}, 5_000);
