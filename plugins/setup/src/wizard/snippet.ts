import { readFile } from 'node:fs/promises';
import * as prompts from '@clack/prompts';
import { ExitCode, type FetchLike, FullstoryError, send } from '@fullstory/cli-core';
import type { SetupAccount } from './options.ts';
import { templatePath } from './paths.ts';

const snippetPath = '/code/v2/snippet';

/**
 * Fetches the org's capture snippet from the public snippet service:
 * `GET {api}/code/v2/snippet?org=<org>&type=CORE&host=…&script=…`. `type=CORE` returns the
 * inline body ready for a <script> tag. The endpoint needs no credential.
 *
 * It bakes in the standard capture hosts, so orgs with custom script hosts or first-party
 * relays need an org-settings-aware endpoint that doesn't exist yet.
 */
export async function fetchCaptureSnippet(
  account: Pick<SetupAccount, 'orgId' | 'hosts'>,
  options: { mock: boolean; fetch: FetchLike },
): Promise<string> {
  const spinner = prompts.spinner();
  spinner.start('Fetching your org’s capture snippet…');

  if (options.mock) {
    const snippet = await readFile(templatePath('mock-snippet.html'), 'utf8');
    spinner.stop(`Got capture snippet for org ${account.orgId} (mock).`);
    return snippet.trim();
  }

  const url = new URL(`${account.hosts.api}${snippetPath}`);
  url.searchParams.set('org', account.orgId);
  url.searchParams.set('type', 'CORE');
  url.searchParams.set('host', account.hosts.capture.host);
  url.searchParams.set('script', account.hosts.capture.script);
  url.searchParams.set('namespace', 'FS');

  try {
    const response = await send(options.fetch, url, { timeoutMs: 10_000 });
    if (!response.ok) throw new Error(`snippet endpoint returned ${response.status}`);
    const body = (await response.text()).trim();
    if (!body.includes('_fs_org')) {
      throw new Error('unexpected response shape (no _fs_org assignment)');
    }
    // The snippet goes into a fenced ```html block in a prompt for an agent that may run with
    // edits auto-approved. A real snippet has no backtick and no closing </script>; either
    // would let a tampered response break out of the fence and add instructions.
    if (body.includes('`') || /<\/script/i.test(body)) {
      throw new Error('snippet contains unexpected characters (backtick or </script>)');
    }
    spinner.stop(`Got capture snippet for org ${account.orgId}.`);
    return `<script>\n${body}\n</script>`;
  } catch (error) {
    spinner.error('Could not fetch your capture snippet.');
    const reason = (error instanceof Error ? error.message : String(error)).replace(/\.$/, '');
    throw new FullstoryError(
      `Failed to fetch the capture snippet from ${url.origin}${url.pathname}: ${reason}.`,
      {
        exitCode: ExitCode.Retryable,
        hint: 'Retry in a minute, or run with --mock to try the flow with a placeholder snippet.',
      },
    );
  }
}
