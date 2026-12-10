import { readFile } from 'node:fs/promises';
import { ExitCode } from './exit-codes.ts';
import { FullstoryError } from './http.ts';

/** Reads a JSON object from a file, or from stdin when the path is `-`. */
export async function readJsonObject(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = path === '-' ? await readStdin() : await readFile(path, 'utf8');
  } catch (error) {
    throw new FullstoryError(`Can't read ${path}: ${(error as Error).message}`, {
      exitCode: ExitCode.Usage,
    });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new FullstoryError(`${path} is not valid JSON.`, { exitCode: ExitCode.InvalidSpec });
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FullstoryError(`${path} must contain a JSON object.`, {
      exitCode: ExitCode.InvalidSpec,
    });
  }
  return value as Record<string, unknown>;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
