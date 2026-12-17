// Module hooks for clack-at-load.ts: adds an import of the prompt library to the login command.
import type { InitializeHook, LoadHook } from 'node:module';

let clackUrl: string;

export const initialize: InitializeHook<string> = data => {
  clackUrl = data;
};

export const load: LoadHook = async (url, context, nextLoad) => {
  const result = await nextLoad(url, context);
  if (!url.endsWith('/commands/login.js')) return result;
  const source = `import ${JSON.stringify(clackUrl)};\n${String(result.source)}`;
  return { ...result, source };
};
