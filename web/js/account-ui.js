// The account sheet: sign in, make an account, and look after it.

import { h, toast } from './util.js';

export function accountPage(root, account) {
  let kind = 'in'; // in | new
  const field = (label, type, name, autocomplete) => h('label', { class: 'field' }, h('span', { text: label }), h('input', { type, name, autocomplete, required: true, maxlength: '200', spellcheck: 'false', autocapitalize: 'none' }));
  const problem = () => h('p', { class: 'form-err', role: 'alert' });

  /** A form that shows its own errors and can't be sent twice. */
  function form(fields, label, fn, cls = 'primary') {
    const err = problem(), go = h('button', { class: `btn ${cls}`, type: 'submit', text: label });
    return h('form', {
      class: 'account-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const v = Object.fromEntries(new FormData(e.currentTarget));
        go.disabled = true;
        err.textContent = '';
        try {
          await fn(v);
          draw();
        } catch (x) {
          err.textContent = x.message;
        } finally {
          go.disabled = false;
        }
      },
    }, ...fields, err, go);
  }

  function signedOut() {
    const tab = (id, text) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(kind === id), text, onclick: () => ((kind = id), draw()) });
    return [
      h('p', { class: 'sheet-intro', text: 'Optional. An account carries your templates, song choices and dial settings to your other devices. Phosphor works the same without one.' }),
      h('div', { class: 'fp-tabs account-tabs', role: 'tablist' }, tab('in', 'Sign in'), tab('new', 'New account')),
      form([field('Name', 'text', 'name', 'username'), field('Password', 'password', 'password', kind === 'new' ? 'new-password' : 'current-password')],
        kind === 'new' ? 'Create account' : 'Sign in',
        async ({ name, password }) => {
          await account.enter(kind, name.trim(), password);
          toast(`Signed in as ${account.me?.name}. This device's templates are in your account now.`, { timeout: 4000 });
        }),
      h('p', { class: 'fine pad', text: kind === 'new' ? 'At least 8 characters. There is no email, so a forgotten password can only be reset on the server.' : 'This is separate from your Spotify login.' }),
    ];
  }

  function signedIn() {
    const more = (title, ...kids) => h('details', { class: 'account-more' }, h('summary', { text: title }), ...kids);
    return [
      h('div', { class: 'account-who' }, h('b', { text: account.me.name }), h('span', { text: account.error || (account.me.at ? 'Everything is in step with your account.' : 'Not synced yet.') })),
      h('p', { class: 'fine pad', text: 'Kept in your account: templates, looks, stars, song and playlist choices, and dial settings. Spotify stays on this device.' }),
      h('div', { class: 'account-acts' },
        h('button', { class: 'btn sm', text: 'Sync now', onclick: async (e) => {
          e.currentTarget.disabled = true;
          await account.sync({ settings: true }).then(() => ((account.error = ''), toast('In step', { timeout: 1500 })), (x) => toast(x.message, { kind: 'error' }));
          draw();
        } }),
        h('button', { class: 'btn ghost sm', text: 'Sign out', onclick: () => account.leave().then(draw) }),
        h('button', { class: 'btn ghost sm', text: 'Sign out everywhere', onclick: () => account.leave(true).then(draw, (x) => toast(x.message, { kind: 'error' })) })),
      more('Change password', form([field('Current password', 'password', 'password', 'current-password'), field('New password', 'password', 'next', 'new-password')], 'Change password', async ({ password, next }) => {
        await account.newPassword(password, next);
        toast('Password changed. Your other devices are signed out.');
      }, '')),
      more('Delete account', h('p', { class: 'fine pad', text: 'Removes the account and what it keeps on the server. Everything stays on this device.' }),
        form([field('Password', 'password', 'password', 'current-password')], 'Delete my account', async ({ password }) => {
          await account.erase(password);
          toast('Account deleted');
        }, 'danger')),
    ];
  }

  function draw() {
    root.replaceChildren(...(account.me ? signedIn() : signedOut()));
  }
  draw();
}
