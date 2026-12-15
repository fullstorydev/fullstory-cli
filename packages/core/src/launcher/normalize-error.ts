import { Errors } from '@oclif/core';
import { echoesArgv, redactFlagValues } from '../base-command.ts';

/**
 * A code outside 1-255 would wrap or hide the failure (256 exits 0), so it counts as unexpected.
 * Only `this.exit(0)` may end with 0.
 */
export function validExitCode(error: Errors.CLIError): number {
  const code: unknown = error.oclif.exit;
  const lowest = error instanceof Errors.ExitError ? 0 : 1;
  return typeof code === 'number' && Number.isInteger(code) && code >= lowest && code <= 255
    ? code
    : 1;
}

/** A frozen or exotic error can't be changed: print what oclif can. */
function redefine(target: object, key: string, value: unknown): void {
  try {
    Object.defineProperty(target, key, { value, writable: true });
  } catch {}
}

/**
 * oclif's text printer maps `suggestions` and walks `cause` as is: `suggestions` that isn't a list, or a
 * looping cause, would replace the message with a TypeError or hang. Drop what it can't read.
 */
export function printable<T>(error: T): T {
  const seen = new Set<unknown>();
  let link: unknown = error;
  while (link && typeof link === 'object' && !seen.has(link)) {
    seen.add(link);
    let suggestions: unknown;
    let cause: unknown;
    try {
      ({ suggestions, cause } = link as { suggestions?: unknown; cause?: unknown });
    } catch {
      break;
    }
    const valid = Array.isArray(suggestions) && suggestions.every(line => typeof line === 'string');
    if (suggestions !== undefined && !valid) {
      const lines = Array.isArray(suggestions)
        ? suggestions.filter(line => typeof line === 'string')
        : [];
      redefine(link, 'suggestions', lines.length ? lines : undefined);
    }
    if (cause !== undefined && (cause === null || typeof cause !== 'object' || seen.has(cause))) {
      redefine(link, 'cause', undefined);
    }
    link = cause;
  }
  return error;
}

/**
 * Decide what an error thrown outside a command's own flow (`help bogus`, a built-in's parse error)
 * should look like: a valid exit code, no flag values echoed back, and usage errors for unknown
 * commands and parse failures. It changes the error in place and returns it.
 */
export function normalizeError<T>(error: T): T {
  if (error instanceof Errors.CLIError) error.oclif.exit = validExitCode(error);
  // Errors from any command, built-ins included, echo unknown flags back; hide their values.
  try {
    if (echoesArgv(error)) (error as Error).message = redactFlagValues((error as Error).message);
  } catch {
    // Some errors (a fetch timeout's DOMException) have a read-only message. Show it as is.
  }
  // `help bogus` throws oclif's own "Command bogus not found." Report it like an unknown command.
  const message = (error as { message?: unknown } | null | undefined)?.message;
  const helpNotFound = /^Command (.+) not found\.$/.exec(
    typeof message === 'string' ? message : '',
  );
  if (error instanceof Errors.CLIError && helpNotFound) {
    error.message = `"${helpNotFound[1]?.replaceAll(':', ' ')}" is not a fullstory command.`;
    error.suggestions = ['Run fullstory --help to see the commands.'];
    error.oclif.exit = 2;
  }
  // Parse errors are usage errors, including the ones built-ins throw without an exit code.
  if (error instanceof Errors.CLIError && 'parse' in error) error.oclif.exit = 2;
  // After a parse error like `help bogus --x`, showing help for `bogus` would throw again and exit 1.
  const context = (error as { parse?: { input?: { context?: { id?: unknown } } } } | null)?.parse
    ?.input?.context;
  if (context?.id === 'help') (error as { showHelp?: boolean }).showHelp = false;
  return error;
}
