// Preloaded with --import: a command adds its own Ctrl-C listener and gets a Ctrl-C (core steps
// aside), then removes the listener and gets a second one, which core must handle.
setTimeout(() => {}, 10_000);
const timer = setInterval(() => {
  if (process.listenerCount('SIGINT') === 0) return;
  clearInterval(timer);
  const own = () => {};
  process.on('SIGINT', own);
  process.kill(process.pid, 'SIGINT');
  setTimeout(() => {
    process.removeListener('SIGINT', own);
    process.kill(process.pid, 'SIGINT');
  }, 50);
}, 10);
