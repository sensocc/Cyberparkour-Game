/**
 * The account screens: register, log in, My Account.
 *
 * Built as its own component for the same reason `SettingsPanel` is: it is a screen with inputs,
 * and that is enough machinery to deserve a file that can be read on its own. Like the settings
 * panel it holds **no authoritative state** - it is handed an account and draws it, and every
 * action is reported upward. The one thing it does own is the *draft* in its fields, because that
 * is what the player is typing.
 *
 * **Validation here is a courtesy, not a guarantee.** The same rules run on the server; this copy
 * exists so a typo is answered without a round trip, not so the server can trust it.
 */

import type { Account } from '../online/account.js';
import { button, el, setHidden } from './dom.js';

export interface AccountPanelCallbacks {
  readonly onLogin: (login: string, password: string) => void;
  readonly onRegister: (login: string, password: string, confirmPassword: string) => void;
  readonly onLogout: () => void;
  readonly onSetUsername: (username: string) => void;
  readonly onBack: () => void;
}

/** Local bounds, mirroring the server's. Kept in one place so the two do not drift silently. */
const LOGIN_MIN = 3;
const LOGIN_MAX = 32;
const PASSWORD_MIN = 8;
const USERNAME_MAX = 24;

type View = 'login' | 'register' | 'account' | 'confirm-logout';

interface Field {
  readonly row: HTMLElement;
  readonly input: HTMLInputElement;
}

export class AccountPanel {
  readonly element: HTMLElement;
  private readonly callbacks: AccountPanelCallbacks;

  private readonly views = new Map<View, HTMLElement>();
  private readonly error: HTMLElement;

  private readonly loginField: Field;
  private readonly loginPassword: Field;
  private readonly registerLogin: Field;
  private readonly registerPassword: Field;
  private readonly registerConfirm: Field;
  private readonly submitLogin: HTMLButtonElement;
  private readonly submitRegister: HTMLButtonElement;
  private readonly submitUsername: HTMLButtonElement;
  private readonly submitLogout: HTMLButtonElement;

  private readonly accountUsername: HTMLElement;
  private readonly accountUid: HTMLElement;
  private readonly usernameEditor: HTMLElement;
  private readonly usernameInput: HTMLInputElement;

  /** Whether a request is in flight: every submit is disabled while true. */
  private busy = false;
  /** Which account is being shown, so the editor can tell "same name" from "changed". */
  private current: Account | null = null;
  private view: View = 'login';

  constructor(callbacks: AccountPanelCallbacks) {
    this.callbacks = callbacks;

    // ---- shared error line, above the buttons on every view
    this.error = el('p', { className: 'account__error', attrs: { role: 'alert' } });
    setHidden(this.error, true);

    // ---- log in
    this.loginField = this.field('Login', 'login', 'username', 'account-login');
    this.loginPassword = this.field('Password', 'password', 'current-password', 'account-password');
    this.submitLogin = button('Log in', {
      className: 'btn btn--primary',
      onClick: () => this.submitLoginForm(),
    });
    const loginView = el('div', { className: 'account__view' });
    loginView.append(
      el('h2', { className: 'screen__heading', text: 'LOG IN' }),
      el('p', { className: 'screen__sub', text: 'The account you registered on any machine.' }),
      this.loginField.row,
      this.loginPassword.row,
      this.error,
      button('Log in', { className: 'btn btn--primary', onClick: () => this.submitLoginForm() }),
      button('Back', { onClick: () => this.callbacks.onBack() }),
    );

    // ---- register
    this.registerLogin = this.field('Login', 'text', 'username', 'register-login');
    this.registerPassword = this.field('Password', 'password', 'new-password', 'register-password');
    this.registerConfirm = this.field(
      'Confirm password',
      'password',
      'new-password',
      'register-confirm',
    );
    this.submitRegister = button('Register', {
      className: 'btn btn--primary',
      onClick: () => this.submitRegisterForm(),
    });
    const registerView = el('div', { className: 'account__view' });
    registerView.append(
      el('h2', { className: 'screen__heading', text: 'REGISTER' }),
      el('p', { className: 'screen__sub', text: 'Pick a login and a password. Your username is set for you.' }),
      this.registerLogin.row,
      this.registerPassword.row,
      this.registerConfirm.row,
      this.error,
      this.submitRegister,
      button('Back', { onClick: () => this.callbacks.onBack() }),
    );

    // ---- my account
    this.accountUsername = el('span', { className: 'account__value' });
    this.accountUid = el('span', { className: 'account__value account__value--uid' });
    this.usernameInput = el('input', {
      className: 'account__input',
      attrs: { type: 'text', maxlength: USERNAME_MAX, 'aria-label': 'New username' },
    });
    this.submitUsername = button('Confirm', {
      className: 'btn btn--primary',
      onClick: () => this.submitUsernameForm(),
    });
    this.usernameEditor = el('div', { className: 'account__editor' });
    this.usernameEditor.append(
      this.usernameInput,
      this.submitUsername,
      button('Cancel', { onClick: () => this.closeEditor() }),
    );
    setHidden(this.usernameEditor, true);

    // **The Edit button sits beside the username**, per the brief, so the username row is built
    // as one row rather than as a definition list with an extra button floating after it.
    const usernameRow = el('div', { className: 'account__row' });
    usernameRow.append(
      el('span', { className: 'account__label', text: 'Username' }),
      this.accountUsername,
      button('Edit', { className: 'btn btn--small', onClick: () => this.openEditor() }),
    );
    // The UID is shown and never editable: it is the identity, not the display name.
    const uidRow = el('div', { className: 'account__row' });
    uidRow.append(
      el('span', { className: 'account__label', text: 'UID' }),
      this.accountUid,
    );

    const accountView = el('div', { className: 'account__view' });
    accountView.append(
      el('h2', { className: 'screen__heading', text: 'MY ACCOUNT' }),
      usernameRow,
      uidRow,
      this.usernameEditor,
      this.error,
      button('Log out', { className: 'btn btn--danger', onClick: () => this.showLogoutPrompt() }),
      button('Back', { className: 'btn btn--primary', onClick: () => this.callbacks.onBack() }),
    );

    // ---- log out confirmation
    this.submitLogout = button('Confirm', {
      className: 'btn btn--danger',
      onClick: () => this.callbacks.onLogout(),
    });
    const confirmView = el('div', { className: 'account__view' });
    confirmView.append(
      el('h2', { className: 'screen__heading', text: 'LOG OUT?' }),
      el('p', {
        className: 'screen__sub',
        text: 'Your account and its progress stay on the server. You can log back in at any time.',
      }),
      this.error,
      this.submitLogout,
      button('Cancel', { onClick: () => this.showAccount(this.current) }),
    );

    this.views.set('login', loginView);
    this.views.set('register', registerView);
    this.views.set('account', accountView);
    this.views.set('confirm-logout', confirmView);

    this.element = el('div', { className: 'panel account' });
    this.element.append(...this.views.values());
    this.showView('login');
  }

  // ---------------------------------------------------------------- views

  showLogin(): void {
    this.clearError();
    this.showView('login');
    this.loginField.input.focus();
  }

  showRegister(): void {
    this.clearError();
    this.showView('register');
    this.registerLogin.input.focus();
  }

  /** The My Account screen for `account`, or back to the menu if there is none. */
  showAccount(account: Account | null): void {
    this.current = account;
    if (!account) {
      this.callbacks.onBack();
      return;
    }
    this.clearError();
    this.closeEditor();
    this.accountUsername.textContent = account.username;
    this.accountUid.textContent = account.uidFormatted;
    this.showView('account');
  }

  showLogoutPrompt(): void {
    this.clearError();
    this.showView('confirm-logout');
  }

  /** Which view is showing, for tests and for the UI to know where Back should go. */
  get currentView(): View {
    return this.view;
  }

  // ---------------------------------------------------------------- state from the controller

  /** Disables every submit while a request is in flight, so it cannot be sent twice. */
  setBusy(busy: boolean): void {
    this.busy = busy;
    for (const submit of [
      this.submitLogin,
      this.submitRegister,
      this.submitUsername,
      this.submitLogout,
    ]) {
      submit.disabled = busy;
    }
    this.element.classList.toggle('account--busy', busy);
  }

  /** Shows a message under the form. `null` clears it. */
  setError(message: string | null): void {
    this.error.textContent = message ?? '';
    setHidden(this.error, message === null);
  }

  private clearError(): void {
    this.setError(null);
  }

  private showView(view: View): void {
    this.view = view;
    for (const [name, node] of this.views) setHidden(node, name !== view);
  }

  // ---------------------------------------------------------------- editing

  private openEditor(): void {
    if (!this.current) return;
    this.clearError();
    this.usernameInput.value = this.current.username;
    setHidden(this.usernameEditor, false);
    this.usernameInput.focus();
    this.usernameInput.select();
  }

  private closeEditor(): void {
    setHidden(this.usernameEditor, true);
  }

  // ---------------------------------------------------------------- submission

  private submitLoginForm(): void {
    if (this.busy) return;
    const login = this.loginField.input.value;
    const password = this.loginPassword.input.value;
    if (login.length === 0 || password.length === 0) {
      this.setError('Please fill in all login/password fields.');
      return;
    }
    this.clearError();
    this.callbacks.onLogin(login, password);
  }

  private submitRegisterForm(): void {
    if (this.busy) return;
    const login = this.registerLogin.input.value;
    const password = this.registerPassword.input.value;
    const confirm = this.registerConfirm.input.value;

    if (login.length === 0 || password.length === 0 || confirm.length === 0) {
      this.setError('Please fill in all login/password fields.');
      return;
    }
    if (password !== confirm) {
      this.setError('Passwords have to match.');
      return;
    }
    if (login.trim().length === 0 || password.trim().length === 0) {
      this.setError('Invalid login/password.');
      return;
    }
    if (login !== login.trimStart() || password !== password.trimStart()) {
      this.setError('Invalid login/password.');
      return;
    }
    if (login.length < LOGIN_MIN || login.length > LOGIN_MAX) {
      this.setError('Invalid login/password.');
      return;
    }
    if (password.length < PASSWORD_MIN) {
      this.setError('Invalid login/password.');
      return;
    }
    this.clearError();
    this.callbacks.onRegister(login, password, confirm);
  }

  private submitUsernameForm(): void {
    if (this.busy) return;
    const username = this.usernameInput.value.trim();
    if (username.length === 0) {
      this.setError('Invalid username.');
      return;
    }
    if (username.length > USERNAME_MAX) {
      this.setError('Invalid username.');
      return;
    }
    if (this.current && username === this.current.username) {
      // No change is not an error, but it is also not a request.
      this.closeEditor();
      return;
    }
    this.clearError();
    this.callbacks.onSetUsername(username);
  }

  /** Called by the controller once a username change succeeded. */
  applyUsername(account: Account): void {
    this.current = account;
    this.accountUsername.textContent = account.username;
    this.closeEditor();
  }

  // ---------------------------------------------------------------- building blocks

  private field(
    label: string,
    type: string,
    autocomplete: string,
    id: string,
  ): Field {
    const input = el('input', {
      className: 'account__input',
      attrs: { type, autocomplete, id, name: id },
    });
    const row = el('label', { className: 'account__field' });
    row.setAttribute('for', id);
    row.append(el('span', { className: 'account__label', text: label }), input);
    return { row, input };
  }
}
