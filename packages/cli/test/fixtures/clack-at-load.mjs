// Preloaded with --import: makes the login command import the prompt library as soon as oclif
// loads it, the way a plugin with a top-level import does (login itself imports it only when it
// prompts). CLACK_URL is that library's entry point.
import { registerHooks } from 'node:module';

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.endsWith('/commands/login.js')) return result;
    const source = `import ${JSON.stringify(process.env.CLACK_URL)};\n${String(result.source)}`;
    return { ...result, source };
  },
});
