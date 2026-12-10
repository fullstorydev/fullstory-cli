import { ExitCode, FullstoryError } from '@fullstory/cli-core';
import { describe, expect, it, vi } from 'vitest';
import { clackStub, fetchStub, makeAccount } from './support/helpers.ts';

const clack = clackStub();
vi.mock('@clack/prompts', () => clack);

const { fetchCaptureSnippet } = await import('../src/wizard/snippet.ts');

const account = makeAccount();

/** A body shaped like the real snippet service response. */
const validBody = `window['_fs_org']='o-1G1-na1';(function(m,n){/* ... */})(window,document);`;

function respondWith(body: string, status = 200) {
  return fetchStub([new Response(body, { status })]);
}

describe('fetchCaptureSnippet', () => {
  it('returns the packaged placeholder in mock mode without touching the network', async () => {
    const { fn } = respondWith(validBody);
    const snippet = await fetchCaptureSnippet(account, { mock: true, fetch: fn });

    expect(fn).not.toHaveBeenCalled();
    expect(snippet).toContain('_fs_org');
    expect(snippet.startsWith('<script>')).toBe(true);
  });

  it('asks the snippet service for the org, capture hosts, and the CORE type', async () => {
    const { fn, calls } = respondWith(validBody);
    await fetchCaptureSnippet(account, { mock: false, fetch: fn });

    const url = new URL(calls[0]?.url ?? '');
    expect(url.origin).toBe('https://api.fullstory.com');
    expect(url.pathname).toBe('/code/v2/snippet');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      org: 'o-1G1-na1',
      type: 'CORE',
      host: 'fullstory.com',
      script: 'edge.fullstory.com/s/fs.js',
      namespace: 'FS',
    });
  });

  it('uses the EU hosts for an EU org', async () => {
    const { fn, calls } = respondWith(validBody);
    await fetchCaptureSnippet(makeAccount('https://api.eu1.fullstory.com'), {
      mock: false,
      fetch: fn,
    });

    const url = new URL(calls[0]?.url ?? '');
    expect(url.origin).toBe('https://api.eu1.fullstory.com');
    expect(url.searchParams.get('host')).toBe('eu1.fullstory.com');
  });

  it('wraps the body in a script tag', async () => {
    const { fn } = respondWith(`  ${validBody}  `);
    expect(await fetchCaptureSnippet(account, { mock: false, fetch: fn })).toBe(
      `<script>\n${validBody}\n</script>`,
    );
  });

  it('rejects a non-2xx response as retryable', async () => {
    const { fn } = respondWith('nope', 503);
    const failure = fetchCaptureSnippet(account, { mock: false, fetch: fn });
    await expect(failure).rejects.toThrow(/returned 503/);
    await expect(failure).rejects.toMatchObject({ exitCode: ExitCode.Retryable });
  });

  it('rejects a response that carries no _fs_org assignment', async () => {
    const { fn } = respondWith('<html>login required</html>');
    await expect(fetchCaptureSnippet(account, { mock: false, fetch: fn })).rejects.toThrow(
      /unexpected response shape/,
    );
  });

  // The snippet goes into a fenced ```html block in a prompt for an auto-approving agent. A
  // backtick or a closing </script> would let a tampered response break out of the fence.
  it('rejects a body containing a backtick', async () => {
    const { fn } = respondWith(`${validBody}\`alert(1)\``);
    await expect(fetchCaptureSnippet(account, { mock: false, fetch: fn })).rejects.toThrow(
      /unexpected characters/,
    );
  });

  it.each(['</script>', '</SCRIPT >', '</script foo'])(
    'rejects a body containing %s',
    async payload => {
      const { fn } = respondWith(`${validBody}${payload}`);
      await expect(fetchCaptureSnippet(account, { mock: false, fetch: fn })).rejects.toThrow(
        /unexpected characters/,
      );
    },
  );

  it('names the endpoint and the --mock escape hatch when the fetch fails', async () => {
    const { fn } = fetchStub([new Error('ECONNREFUSED')]);
    const failure = fetchCaptureSnippet(account, { mock: false, fetch: fn });
    await expect(failure).rejects.toBeInstanceOf(FullstoryError);
    await expect(failure).rejects.toThrow(
      /https:\/\/api\.fullstory\.com\/code\/v2\/snippet: Can't reach api\.fullstory\.com\.$/,
    );
    await expect(failure).rejects.toMatchObject({ hint: expect.stringContaining('--mock') });
  });
});
