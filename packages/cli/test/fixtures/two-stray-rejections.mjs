// Preloaded with --import: two crashes in the same tick.
setTimeout(() => {
  Promise.reject(new Error('first'));
  Promise.reject(new Error('second'));
}, 50);
setTimeout(() => {}, 5_000);
