/**
 * Owns "who is logged in", and nothing else.
 *
 * The UI is handed an account and draws it; the menu asks this controller and shows the buttons
 * the answer implies. Keeping the state in one object rather than spread across the menu is what
 * makes "immediately after login, without restarting the game" true by construction: the panel
 * reports back, this notifies, every listener redraws.
 *
 * It is also the only thing that talks to `AccountClient`, so a future cloud-save feature can
 * share the same identity without a second source of truth.
 */

import { AccountError, AccountClient, messageFor, type Account } from './account.js';

export type AccountListener = (account: Account | null) => void;

export class AccountController {
  private readonly client: AccountClient;
  private readonly listeners = new Set<AccountListener>();
  private account: Account | null = null;

  constructor(client: AccountClient) {
    this.client = client;
  }

  /** The account in force, or null. */
  get current(): Account | null {
    return this.account;
  }

  get loggedIn(): boolean {
    return this.account !== null;
  }

  /** Registers and logs in. Throws `AccountError` with a player-facing message. */
  async register(login: string, password: string, confirmPassword: string): Promise<Account> {
    try {
      const account = await this.client.register(login, password, confirmPassword);
      this.set(account);
      return account;
    } catch (error) {
      throw error instanceof AccountError ? error : new AccountError('server_error');
    }
  }

  async login(login: string, password: string): Promise<Account> {
    try {
      const account = await this.client.login(login, password);
      this.set(account);
      return account;
    } catch (error) {
      throw error instanceof AccountError ? error : new AccountError('server_error');
    }
  }

  /**
   * Logs out.
   *
   * **Local state is cleared whatever the network does.** A player who pressed "log out" must not
   * be left looking logged in because the request timed out; the server session expires on its
   * own if it was never deleted.
   */
  async logout(): Promise<void> {
    await this.client.logout();
    this.set(null);
  }

  async setUsername(username: string): Promise<Account> {
    try {
      const account = await this.client.setUsername(username);
      this.set(account);
      return account;
    } catch (error) {
      throw error instanceof AccountError ? error : new AccountError('server_error');
    }
  }

  /**
   * Reads the session from the server at boot.
   *
   * A returning player with a live cookie is logged in before the menu is drawn, so the menu never
   * flashes "Log in" at somebody who is already signed in. A network failure is *not* an error
   * here: it means "cannot know", and the safe rendering of "cannot know" is logged out.
   */
  async restore(): Promise<Account | null> {
    try {
      const account = await this.client.me();
      this.set(account);
      return account;
    } catch {
      this.set(null);
      return null;
    }
  }

  subscribe(listener: AccountListener): () => void {
    this.listeners.add(listener);
    listener(this.account);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private set(account: Account | null): void {
    this.account = account;
    for (const listener of this.listeners) listener(account);
  }
}

/** A player-facing message for anything thrown by this module. */
export function describeAccountError(error: unknown): string {
  return messageFor(error);
}
