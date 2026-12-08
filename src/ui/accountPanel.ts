/**
 * The account screens: register, log in, My Account, log out.
 *
 * **A full screen, not a bare panel.** This was a `.panel` on its own, which broke it in two
 * ways that only showed up in a browser: `#ui-root` is `pointer-events: none` and re-enables only
 * `.screen`, so nothing inside could be clicked or typed into; and the panel had no `[hidden]`
 * rule of its own, so `setHidden` did nothing. It is now `screen screen--account` wrapping a
 * `panel`, exactly like `SettingsPanel` - which is the shape that already worked.
 *
 * **One view at a time, and only when asked for.** Each view carries its own `[hidden]` rule of
 * equal specificity to the rule that displays it, so "hidden" always wins; and the panel is not
 * shown until `GameUi` activates it, which only happens from a menu button. Before this, all
 * four views stacked into one scroller: LOG IN, REGISTER, MY ACCOUNT and LOG OUT? at once.
 *
 * Like the settings panel it holds **no authoritative state** - the account is handed to it and
 * it draws it. The one thing it owns is the draft in its fields, because that is what is being
 * typed.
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
const PASSWORD_MAX = 200;
const USERNAME_MAX = 24;

type View = 'login' | 'register' | 'account' | 'confirm-logout';

interface Field {
  readonly row: HTMLElement;
  readonly input: HTMLInputElement;
}

export class AccountPanel {
  /** The full-screen wrapper. This is what `GameUi.setActive` shows and hides. */
  readonly element: HTMLElement;
  private readonly callbacks: AccountPanelCallbacks;

  private readonly views = new Map<View, HTMLElement>();
  /** One message line per view: **an element can only have one parent**, so a shared one would
   * only ever appear in whichever view was built last. */
  private readonly errors = new Map<View, HTMLElement>();

  private readonly loginFields: readonly Field[];
  private readonly registerFields: readonly Field[];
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

    // ---- log in
    this.loginField = this.field('Login', 'text', 'username', 'account-login', LOGIN_MAX);
    this.loginPassword = this.field('Password', 'password', 'current-password', 'account-password', PASSWORD_MAX);
    this.loginFields = [this.loginField, this.loginPassword];
    this.submitLogin = button('Log in', {
      className: 'btn btn--primary',
      onClick: () => this.submitLoginForm(),
    });
    const loginView = this.viewWith('login', [
      el('h2', { className: 'screen__heading', text: 'LOG IN' }),
      el('p', { className: 'screen__sub', text: 'The account you registered on any machine.' }),
      this.loginField.row,
      this.loginPassword.row,
      this.submitLogin,
      button('Back', { onClick: () => this.callbacks.onBack() }),
    ]);

    // ---- register
    this.registerLogin = this.field('Login', 'text', 'username', 'register-login', LOGIN_MAX);
    this.registerPassword = this.field('Password', 'password', 'new-password', 'register-password', PASSWORD_MAX);
    this.registerConfirm = this.field(
      'Confirm password',
      'password',
      'new-password',
      'register-confirm',
      PASSWORD_MAX,
    );
    this.registerFields = [this.registerLogin, this.registerPassword, this.registerConfirm];
    this.submitRegister = button('Register', {
      className: 'btn btn--primary',
      onClick: () => this.submitRegisterForm(),
    });
    const registerView = this.viewWith('register', [
      el('h2', { className: 'screen__heading', text: 'REGISTER' }),
      el('p', {
        className: 'screen__sub',
        text: 'Pick a login and a password. Your username is set for you and can be changed later.',
      }),
      this.registerLogin.row,
      this.registerPassword.row,
      this.registerConfirm.row,
      this.submitRegister,
      button('Back', { onClick: () => this.callbacks.onBack() }),
    ]);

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

    // **The Edit button sits beside the username**, per the brief, so the username row is one row
    // rather than a definition list with a button trailing after it.
    const usernameRow = el('div', { className: 'account__row' });
    usernameRow.append(
      el('span', { className: 'account__label', text: 'Username' }),
      this.accountUsername,
      button('Edit', { className: 'btn btn--small', onClick: () => this.openEditor() }),
    );
    // The UID is shown and never editable: it is the identity, not the display name.
    const uidRow = el('div', { className: 'account__row' });
    uidRow.append(el('span', { className: 'account__label', text: 'UID' }), this.accountUid);

    const accountView = this.viewWith('account', [
      el('h2', { className: 'screen__heading', text: 'MY ACCOUNT' }),
      usernameRow,
      uidRow,
      this.usernameEditor,
      button('Log out', { className: 'btn btn--danger', onClick: () => this.showLogoutPrompt() }),
      button('Back', { className: 'btn btn--primary', onClick: () => this.callbacks.onBack() }),
    ]);

    // ---- log out confirmation
    this.submitLogout = button('Confirm', {
      className: 'btn btn--danger',
      onClick: () => this.callbacks.onLogout(),
    });
    const confirmView = this.viewWith('confirm-logout', [
      el('h2', { className: 'screen__heading', text: 'LOG OUT?' }),
      el('p', {
        className: 'screen__sub',
        text: 'Your account and its progress stay on the server. You can log back in at any time.',
      }),
      this.submitLogout,
      button('Cancel', { onClick: () => this.showAccountView() }),
    ]);

    const panel = el('div', { className: 'panel account' });
    panel.append(loginView, registerView, accountView, confirmView);

    this.element = el('div', { className: 'screen screen--account' });
    this.element.append(panel);

    // Enter submits, which is what a form is expected to do.
    for (const field of [...this.loginFields, ...this.registerFields]) {
      field.input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (this.loginFields.includes(field)) this.submitLoginForm();
        else this.submitRegisterForm();
      });
    }
    this.usernameInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.submitUsernameForm();
    });

    this.showView('login');
  }

  /**
   * Builds one view and its message line.
   *
   * The error line goes directly above the buttons, which is where a form's message belongs -
   * under the field that produced it, not at the bottom of the panel.
   */
  private viewWith(name: View, children: readonly HTMLElement[]): HTMLElement {
    const error = el('p', { className: 'account__error', attrs: { role: 'alert' } });
    setHidden(error, true);
    this.errors.set(name, error);
    const view = el('div', { className: 'account__view' });
    // The message sits before the last two children (the submit and Back buttons).
    const head = children.slice(0, -2);
    const tail = children.slice(-2);
    view.append(...head, error, ...tail);
    this.views.set(name, view);
    return view;
  }

  // ---------------------------------------------------------------- views

  showLogin(): void {
    this.clearFields(this.loginFields);
    this.showView('login');
    this.focusSoon(this.loginField.input);
  }

  showRegister(): void {
    this.clearFields(this.registerFields);
    this.showView('register');
    this.focusSoon(this.registerLogin.input);
  }

  /** Refreshes the My Account view from `account`; does not navigate. */
  showAccount(account: Account | null): void {
    this.current = account;
    if (!account) return;
    this.closeEditor();
    this.accountUsername.textContent = account.username;
    this.accountUid.textContent = account.uidFormatted;
    this.showView('account');
  }

  showLogoutPrompt(): void {
    this.showView('confirm-logout');
  }

  /** Which view is showing, for tests and for the UI to know where Back should go. */
  get currentView(): View {
    return this.view;
  }

  /**
   * Applies an auth-state change without navigating away.
   *
   * **`setAccount(null)` used to call `onBack()`,** so the boot-time session check - which finds
   * no session for anybody who is not logged in - walked the player out of whatever screen they
   * were on. Logging out did the same. State changes are now just that: state.
   */
  setAccount(account: Account | null): void {
    this.current = account;
    if (account) {
      this.accountUsername.textContent = account.username;
      this.accountUid.textContent = account.uidFormatted;
      return;
    }
    this.closeEditor();
    this.accountUsername.textContent = '';
    this.accountUid.textContent = '';
    // If the account screen is open and the account has gone, fall back to logging in.
    if (this.view === 'account' || this.view === 'confirm-logout') this.showView('login');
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

  /** Shows a message under the fields of the view in front. `null` clears it. */
  setError(message: string | null): void {
    for (const [name, node] of this.errors) {
      if (name !== this.view) {
        // Clear the others too: a stale message must not appear on the next screen visited.
        node.textContent = '';
        setHidden(node, true);
        continue;
      }
      node.textContent = message ?? '';
      setHidden(node, message === null);
    }
  }

  private clearError(): void {
    this.setError(null);
  }

  private showView(view: View): void {
    this.view = view;
    this.clearError();
    for (const [name, node] of this.views) setHidden(node, name !== view);
  }

  /** Focuses after the view has been un-hidden, so the browser does not ignore the call. */
  private focusSoon(input: HTMLInputElement): void {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => input.focus());
    } else {
      input.focus();
    }
  }

  // ---------------------------------------------------------------- editing

  private openEditor(): void {
    if (!this.current) return;
    this.clearError();
    this.usernameInput.value = this.current.username;
    setHidden(this.usernameEditor, false);
    this.focusSoon(this.usernameInput);
    this.usernameInput.select();
  }

  private closeEditor(): void {
    setHidden(this.usernameEditor, true);
  }

  /**
   * Empties a set of fields.
   *
   * **Reopening a form must not show the last attempt's values.** Measured in a browser: leaving
   * Register and coming back kept the old login, and the password kept all nineteen stale
   * characters - so the next attempt failed with "Passwords have to match." against a password
   * nobody had typed. A password that survives a closed form is also a small smell on a shared
   * machine.
   */
  private clearFields(fields: readonly Field[]): void {
    for (const field of fields) field.input.value = '';
  }

  /** Back from the log-out prompt returns to the account view when there is one. */
  private showAccountView(): void {
    if (this.current) this.showAccount(this.current);
    else this.callbacks.onBack();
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
    // Mismatch first: it is the error a player is most likely to have made, even if the
    // password is also too short.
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
    this.callbacks.onRegister(login, password, confirm);
  }

  private submitUsernameForm(): void {
    if (this.busy) return;
    const username = this.usernameInput.value.trim();
    if (username.length === 0 || username.length > USERNAME_MAX) {
      this.setError('Invalid username.');
      return;
    }
    if (this.current && username === this.current.username) {
      // No change is not an error, but it is also not a request.
      this.closeEditor();
      return;
    }
    // **Confirm puts the editor away immediately, not when the server answers.**
    // The brief is explicit that the field and its buttons vanish on Confirm. Waiting for the
    // round trip left an input and a spinner-worth of dead buttons on screen for however long the
    // network took, and on a slow connection they stayed there indefinitely. A failure is
    // reported on the view's own error line, which is visible with the editor closed; pressing
    // Edit again reopens with the current username in the field.
    this.closeEditor();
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
    maxLength: number,
  ): Field {
    const input = el('input', {
      className: 'account__input',
      attrs: { type, autocomplete, id, name: id, maxlength: maxLength },
    });
    const row = el('label', { className: 'account__field' });
    row.setAttribute('for', id);
    row.append(el('span', { className: 'account__label', text: label }), input);
    return { row, input };
  }
}
