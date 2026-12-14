// Preloaded with --import: keeps the CLI alive, then sends it Ctrl-C once run.js is listening.
// STDERR_TTY=1 makes stderr claim to be a terminal at that moment (earlier would confuse oclif).
setTimeout(() => {}, 10_000);
const timer = setInterval(() => {
  if (process.listenerCount('SIGINT') === 0) return;
  clearInterval(timer);
  if (process.env.STDERR_TTY) process.stderr.isTTY = true;
  process.kill(process.pid, 'SIGINT');
}, 10);
