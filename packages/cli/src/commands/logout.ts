import {
  BaseCommand,
  deleteLogin,
  loadConfig,
  loadLogin,
  revokeRefreshToken,
  saveConfig,
  withLoginLock,
} from '@fullstory/cli-core';

export interface LogoutResult {
  loggedOut: boolean;
}

export default class Logout extends BaseCommand {
  static override summary = 'Log out and remove the saved login and default org.';

  async run(): Promise<LogoutResult> {
    await this.parse(Logout);
    // Under the lock, so a refresh in progress can't save the login again after this.
    const login = await withLoginLock(this.config.configDir, undefined, async () => {
      const saved = await loadLogin(this.config.configDir).catch(() => undefined);
      await deleteLogin(this.config.configDir);
      return saved;
    });
    if (!login) {
      this.log('Not logged in.');
      return { loggedOut: false };
    }

    if (login.refreshToken) {
      await revokeRefreshToken(globalThis.fetch, {
        authServer: login.authServer,
        clientId: login.clientId,
        refreshToken: login.refreshToken,
      }).catch((error: Error) => {
        this.warn(`Removed the login here, but couldn't end it on the server: ${error.message}`);
      });
    }
    await this.forgetDefaultOrg();

    this.log(`Logged out${login.email ? ` ${login.email}` : ''}.`);
    return { loggedOut: true };
  }

  private async forgetDefaultOrg(): Promise<void> {
    const config = await loadConfig(this.config.configDir).catch(() => undefined);
    if (!config?.defaultOrg) return;
    const { defaultOrg: _defaultOrg, ...rest } = config;
    await saveConfig(this.config.configDir, rest);
  }
}
