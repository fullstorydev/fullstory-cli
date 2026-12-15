// Preloaded with --import: the command keeps printing after a stray crash was reported.
setTimeout(() => {
  Promise.reject(new Error('stray failure'));
  setTimeout(() => process.stdout.write('LATE RESULT'), 100);
}, 50);
setTimeout(() => {}, 5_000);
