import { spawn } from 'node:child_process';

/**
 * Asks the system to open a URL in the default browser. Any failure is ignored, so callers always
 * print the link. The URL is passed as one argument and never through a shell.
 */
export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): void {
  const [command, args] =
    platform === 'darwin'
      ? ['open', [url]]
      : platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Starting the command failed right away. The printed link still works.
  }
}
