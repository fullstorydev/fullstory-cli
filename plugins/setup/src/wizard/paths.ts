import { fileURLToPath } from 'node:url';

/**
 * Path to a file in the plugin's templates folder. This file sits two levels below the
 * package root in both src/ and dist/, so the same relative path works from either.
 */
export function templatePath(name: string): string {
  return fileURLToPath(new URL(`../../templates/${name}`, import.meta.url));
}
