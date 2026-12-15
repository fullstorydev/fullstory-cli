// Module hooks for clack-at-load.mjs: adds an import of the prompt library to the login command.
let clackUrl;

export function initialize(data) {
  clackUrl = data;
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!url.endsWith('/commands/login.js')) return result;
  const source = `import ${JSON.stringify(clackUrl)};\n${String(result.source)}`;
  return { ...result, source };
}
