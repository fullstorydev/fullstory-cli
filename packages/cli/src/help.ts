import {
  currentTerminal,
  EnvVar,
  isPersonAtTerminal,
  loadConfig,
  loadLogin,
  resolveOutputMode,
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
    const config = await loadConfig(this.config.configDir).catch(() => undefined);
    const defaultOrg =
      process.env[EnvVar.Org] ??
      config?.defaultOrg ??
      (login?.orgs.length === 1 ? login.orgs[0] : undefined);
    this.log(
      renderHome({
        bin: this.config.bin,
        version: this.config.version,
        usingApiKey: Boolean(process.env[EnvVar.ApiKey]),
        login,
        defaultOrg,
      }),
    );
  }
}
