// Preloaded with --import: a rejection with a value that can't become a string.
setTimeout(() => Promise.reject(Object.create(null)), 50);
setTimeout(() => {}, 5_000);
