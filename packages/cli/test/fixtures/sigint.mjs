// Preloaded with --import: keeps the CLI alive, then sends it Ctrl-C once run.js is listening.
setTimeout(() => {}, 10_000);
const timer = setInterval(() => {
  if (process.listenerCount('SIGINT') === 0) return;
  clearInterval(timer);
  process.kill(process.pid, 'SIGINT');
}, 10);
