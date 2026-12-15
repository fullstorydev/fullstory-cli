import { spawn } from 'node:child_process';

/**
 * Asks the system to open a URL in the default browser. Returns false only when the command can't
 * start at all; a missing or failing command is not reported, so callers always print the link.
 * The URL is passed as one argument and never through a shell.
 */
export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): boolean {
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
    return true;
  } catch {
    return false;
  }
}
