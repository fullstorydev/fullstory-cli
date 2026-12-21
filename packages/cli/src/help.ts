import {
  ConfigError,
  currentTerminal,
  isPersonAtTerminal,
  LoginStoreError,
  loadConfig,
  loadLogin,
  orgsInRegion,
  printBanner,
  resolveOutputMode,
  resolveTarget,
  shouldShowBanner,
  targetEnvInputs,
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
    const mode = resolveOutputMode(process.env, terminal, false);
    if (!bare || !isPersonAtTerminal(mode, terminal)) {
      return super.showRootHelp();
    }

    const showBanner = shouldShowBanner({
      env: process.env,
      mode,
      terminal,
      stderrIsTTY: Boolean(process.stderr.isTTY),
      argv: [],
    });
    // The page below has its own version line, so no header when the banner doesn't fit.
    if (showBanner) await printBanner({ version: this.config.version, header: false });

    // Local files only: the page must show instantly, even offline.
    const login = await loadLogin(this.config.configDir).catch((error: unknown) =>
      error instanceof LoginStoreError ? error : undefined,
    );
    const savedLogin = login instanceof LoginStoreError ? undefined : login;
    const config = await loadConfig(this.config.configDir).catch((error: Error) =>
      error instanceof ConfigError ? error : new ConfigError(error.message),
    );
    // The org a command would use right now, or none when it would stop.
    const target = resolveTarget({
      ...targetEnvInputs(process.env),
      login,
      config,
      bin: this.config.bin,
    });
    const usingApiKey = target.credential?.kind === 'apiKey';
    const defaultOrg = target.ok ? target.org : undefined;
    // A damaged file is replaced by a new login, so it reads as logged out. One to move first isn't.
    const mustFixFirst = login instanceof LoginStoreError && login.fixFirst !== undefined;
    const loginProblem =
      mustFixFirst && !target.ok
        ? [target.problem.message, target.problem.hint].filter(Boolean).join(' ')
        : undefined;
    this.log(
      renderHome({
        bin: this.config.bin,
        version: this.config.version,
        usingApiKey,
        login:
          usingApiKey || !savedLogin
            ? undefined
            : { ...savedLogin, orgs: orgsInRegion(savedLogin) },
        defaultOrg,
        loginProblem,
      }),
    );
  }
}
