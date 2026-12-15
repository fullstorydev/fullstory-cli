import { join } from 'node:path';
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
    // Under the lock, so a refresh in progress can't save the login again after this.
    const login = await withLoginLock(this.config.configDir, undefined, async () => {
      const saved = await loadLogin(this.config.configDir).catch(error => {
        if (error instanceof LoginStoreError) return 'damaged' as const;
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

  private async forgetDefaultOrg(): Promise<void> {
    const path = join(this.config.configDir, 'config.json');
    // The login is gone by now, so logging out worked. Only the default org may stay behind.
    const warn = (reason: string) =>
      this.warn(`Logged out, but couldn't remove the default org: ${reason}`);
    // The read error already names the file.
    const config = await loadConfig(this.config.configDir).catch((error: Error) => {
      warn(error.message);
      return undefined;
    });
    if (!config?.defaultOrg) return;
    const { defaultOrg: _defaultOrg, ...rest } = config;
    await saveConfig(this.config.configDir, rest).catch((error: Error) =>
      warn(`${path}: ${error.message}`),
    );
  }
}
