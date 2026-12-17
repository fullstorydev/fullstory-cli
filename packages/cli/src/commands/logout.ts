import {
  BaseCommand,
  deleteLogin,
  LoginStoreError,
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
    // Nothing saved needs no lock, so a read-only config dir can't fail it. A damaged file still takes it.
    const nothingSaved = (await loadLogin(this.config.configDir).catch(() => null)) === undefined;
    // Under the lock, so a refresh in progress can't save the login again after this.
    const login = nothingSaved
      ? undefined
      : await withLoginLock(this.config.configDir, {}, async () => {
          const saved = await loadLogin(this.config.configDir).catch(error => {
            // A file that needs fixing first, like a folder, is left for the person.
            if (error instanceof LoginStoreError && !error.fixFirst) return 'damaged' as const;
            throw error;
          });
          await deleteLogin(this.config.configDir);
          return saved;
        });
    if (login === 'damaged') {
      // A damaged file has no refresh token to send, so the server keeps the login until it expires.
      this.warn(
        "Removed the saved login, but it was damaged, so it couldn't be ended on the server. It stops working within 30 days.",
      );
      await this.forgetDefaultOrg();
      this.log('Logged out.');
      return { loggedOut: true };
    }
    if (!login) {
      // An earlier logout may have left it behind when config.json couldn't be written.
      await this.forgetDefaultOrg('Not logged in');
      this.log('Not logged in.');
      return { loggedOut: false };
    }

    if (login.refreshToken) {
      await revokeRefreshToken(this.fetchWithUserAgent, {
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

  /** `outcome` says what happened to the login, since that already worked. */
  private async forgetDefaultOrg(outcome = 'Logged out'): Promise<void> {
    // Read and write errors already name the file.
    const warn = (error: Error) =>
      this.warn(`${outcome}, but couldn't remove the default org: ${error.message}`);
    const config = await loadConfig(this.config.configDir).catch((error: Error) => {
      warn(error);
      return undefined;
    });
    if (!config?.defaultOrg) return;
    const { defaultOrg: _defaultOrg, ...rest } = config;
    await saveConfig(this.config.configDir, rest).catch(warn);
  }
}
