// Preloaded with --import: 1 MB on stdout, then a crash nothing awaits.
setTimeout(() => {
  process.stdout.write('x'.repeat(1_000_000));
  Promise.reject(new Error('stray failure'));
}, 50);
setTimeout(() => {}, 5_000);
