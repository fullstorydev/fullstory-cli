import { readFile } from 'node:fs/promises';
import { ExitCode } from './exit-codes.ts';
import { FullstoryError } from './http.ts';
import { quoted } from './output.ts';

/** Reads a JSON object from a file, or from stdin when the path is `-`. */
export async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  const shown = path === '-' ? 'stdin' : (quoted(path) ?? path);
  let text: string;
  try {
    text = path === '-' ? await readStdin() : await readFile(path, 'utf8');
  } catch (error) {
    throw new FullstoryError(`Can't read ${shown}: ${reasonOf(error)}.`, {
      exitCode: ExitCode.Usage,
    });
  }
  let value: unknown;
  try {
    // Some editors start a UTF-8 file with a byte order mark, which JSON.parse rejects.
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new FullstoryError(`${shown} is not valid JSON.`, { exitCode: ExitCode.InvalidSpec });
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FullstoryError(`${shown} must contain a JSON object.`, {
      exitCode: ExitCode.InvalidSpec,
    });
  }
  return value as Record<string, unknown>;
}

/**
 * Node's reason without the step that failed or the path it repeats, like
 * "ENOENT: no such file or directory" from "ENOENT: no such file or directory, open 'x'".
 */
function reasonOf(error: unknown): string {
  return String((error as Error).message)
    .replace(/, \w+(?: '.*')?$/s, '')
    .replace(/\.$/, '');
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
