// Preloaded with --import: 1 MB goes to stdout, the command name is unknown, and Ctrl-C arrives
// while the usage error and that output are still draining.
process.stdout.write('z'.repeat(1_000_000));
setTimeout(() => process.kill(process.pid, 'SIGINT'), 300);
setTimeout(() => {}, 5_000);
