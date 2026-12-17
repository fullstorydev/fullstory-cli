// Preloaded with --import: a promise rejection nothing awaits, while the CLI is running.
setTimeout(() => Promise.reject(new Error('stray failure')), 50);
setTimeout(() => {}, 5_000);
