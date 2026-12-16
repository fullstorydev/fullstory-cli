import {
  currentTerminal,
  EnvVar,
  isPersonAtTerminal,
  isSafeApiUrl,
  loadConfig,
  loadLogin,
  loginApiUrlProblem,
  loginDefaultOrg,
  orgsInRegion,
  resolveOutputMode,
  resolveRegion,
} from '@fullstory/cli-core';
import { Help } from '@oclif/core';
import { renderHome } from './home.ts';

/**
 * A person who runs the CLI with no command gets a short page that depends on whether they're
 * logged in. Everyone else, and `--help`, gets the standard help.
 */
export default class FullstoryHelp extends Help {
  protected override async showRootHelp(): Promise<void> {
    const terminal = currentTerminal();
    const bare = process.argv.slice(2).length === 0;
    if (!bare || !isPersonAtTerminal(resolveOutputMode(process.env, terminal, false), terminal)) {
      return super.showRootHelp();
    }

    // Local files only: the page must show instantly, even offline.
    const login = await loadLogin(this.config.configDir).catch(() => undefined);
    const config = await loadConfig(this.config.configDir).catch((error: Error) => error);
    // Commands refuse a key of spaces only, so it doesn't count.
    const usingApiKey = Boolean(process.env[EnvVar.ApiKey]?.trim());
    // An API key wins over the saved login, and only FULLSTORY_ORG picks its org.
    // Commands refuse a login FULLSTORY_API_URL doesn't match, so no org applies then.
    const usableLogin =
      login && !loginApiUrlProblem(login, process.env[EnvVar.ApiUrl]) ? login : undefined;
    const defaultOrg = usingApiKey
      ? apiKeyOrg(process.env[EnvVar.ApiKey]?.trim() ?? '', process.env[EnvVar.Org])
      : usableLogin &&
        loginDefaultOrg(usableLogin, {
          env: process.env[EnvVar.Org],
          configDefault: config instanceof Error ? undefined : config.defaultOrg,
          configProblem: config instanceof Error ? config.message : undefined,
        }).org;
    this.log(
      renderHome({
        bin: this.config.bin,
        version: this.config.version,
        usingApiKey,
        login: usingApiKey || !login ? undefined : { ...login, orgs: orgsInRegion(login) },
        defaultOrg,
      }),
    );
  }
}

/**
 * FULLSTORY_ORG for an API key, unless commands would refuse it: for being in another region, or
 * for a FULLSTORY_API_URL that isn't safe to send the key to.
 */
function apiKeyOrg(apiKey: string, env: string | undefined): string | undefined {
  const org = env?.trim() || undefined;
  if (!org) return undefined;
  const override = process.env[EnvVar.ApiUrl];
  if (override && !isSafeApiUrl(override)) return undefined;
  return resolveRegion({ kind: 'apiKey', apiKey }, org).status === 'mismatch' ? undefined : org;
}
