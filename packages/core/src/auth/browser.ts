import { spawn } from 'node:child_process';

/**
 * Asks the system to open a URL in the default browser. Returns false only if starting the command
 * throws right away. A missing or failing command shows up later and is ignored, so callers always
 * print the link. The URL is passed as one argument and never through a shell.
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
