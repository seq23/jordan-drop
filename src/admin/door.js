// The door: first-time setup by one-time link, sign in, and "Forgot passcode?".
// Docs: cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html
import { html, page, redirect, getSetting, setSetting, run, readForm } from '../lib/core.js';
import { hasPasscode, setPasscode, checkPasscode, allow, clientIp, startSession, sameOrigin, linkWorks, takeLink, makeLink, clearLinks } from '../lib/security.js';
import { emailReady, sendEmail } from '../lib/email.js';
import { doorPage } from '../pages/layout.js';

export const MIN_PASSCODE = 6;
export const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const TOO_MANY = 'Too many tries. Wait 15 minutes, then try again.';

// A link's key sits in the address, so these pages never send it to another site.
const door$ = (settings, title, body, status = 200) => {
  const res = doorPage({ settings, title, body, status });
  res.headers.set('referrer-policy', 'same-origin');
  return res;
};
const note = (error) => (error ? html`<p class="flash bad" role="alert">${error}</p>` : '');
const passcodeFields = html`<label for="passcode">Your new passcode <small>At least ${MIN_PASSCODE} letters or numbers.</small></label>
<input id="passcode" name="passcode" type="password" autocomplete="new-password" minlength="${MIN_PASSCODE}" required>
<label for="again">Type it again</label>
<input id="again" name="again" type="password" autocomplete="new-password" minlength="${MIN_PASSCODE}" required>`;
const passcodeProblem = (form) => {
  const passcode = String(form.get('passcode') || '');
  if (passcode.length < MIN_PASSCODE) return `Use at least ${MIN_PASSCODE} letters or numbers.`;
  return passcode === String(form.get('again') || '') ? '' : 'The two did not match. Try again.';
};

const setupForm = (settings, key, { error = '', status = 200, email = '' } = {}) => door$(settings, 'First time', html`
<h1>Welcome, ${settings.owner_name}</h1>
<p>Make a passcode. You will use it to open your shop's back room.</p>
${note(error)}
<form method="post" action="/admin/setup"><input type="hidden" name="key" value="${key}">
<label for="email">Your email <small>Only used if you forget your passcode. Buyers never see it.</small></label>
<input id="email" name="email" type="email" autocomplete="email" value="${email}" maxlength="120" required>
${passcodeFields}
<p><button class="full">Make my passcode</button></p></form>`, status);

const noLink = (settings) => door$(settings, 'First time', html`<h1>Open your setup link</h1>
<p>Your welcome email has a setup link. Tap it to make your passcode.</p>
<p class="hint">The link keeps working until you make your passcode. Tap it as often as you like.</p>`);

const deadSetup = (settings) => door$(settings, 'Link ran out', html`<h1>This link does not work any more</h1>
<p>This setup link is no longer active. If you already made your passcode, sign in. If not, reply to your welcome email and ask for a new link.</p>`, 410);

const deadReset = (settings) => door$(settings, 'Link ran out', html`<h1>This link does not work any more</h1>
<p>A reset link works one time, for 1 hour.</p>
<p><a class="btn full" href="/admin/forgot">Send me a new link</a></p>`, 410);

const loginForm = (settings, { error = '', status = 200, done = false } = {}) => door$(settings, 'Sign in', html`
<h1>Hi again</h1>
${done ? html`<p class="flash" role="status">Your new passcode is saved. Sign in with it.</p>` : ''}
${note(error)}
<form method="post" action="/admin/login">
<label for="passcode">Your passcode</label>
<input id="passcode" name="passcode" type="password" autocomplete="current-password" required>
<p><button class="full">Open my shop</button></p></form>
<p><a class="btn quiet full" href="/admin/forgot">Forgot passcode?</a></p>`, status);

const NOT_ON = html`<p class="flash bad">This shop cannot send email yet, so no reset link can arrive. Reset email starts working after Resend and your own web address are connected. Until then, reply to your welcome email and ask for a new link.</p>`;

const forgotForm = (settings, ready, { error = '', status = 200 } = {}) => door$(settings, 'Forgot passcode', html`
<h1>Forgot your passcode?</h1>
${ready ? '' : NOT_ON}
${note(error)}
<p>Type the email you used when you set up your shop.</p>
<form method="post" action="/admin/forgot">
<label for="email">Your email</label>
<input id="email" name="email" type="email" autocomplete="email" maxlength="120" required>
<p><button class="full">Send me a link</button></p></form>
<p><a class="btn quiet full" href="/admin/login">Back to sign in</a></p>`, status);

// The same page whatever she typed, so it never says which email is on the shop.
const forgotSent = (settings, ready) => door$(settings, 'Check your email', ready ? html`<h1>Check your email</h1>
<p>If that is the email on your shop, a link is on its way. It works one time, for 1 hour. Look in spam too.</p>
<p><a class="btn quiet full" href="/admin/login">Back to sign in</a></p>` : html`<h1>No email was sent</h1>${NOT_ON}
<p><a class="btn quiet full" href="/admin/login">Back to sign in</a></p>`);

// The token goes to her inbox only. The outbox keeps a note, never the link.
async function mailReset(env, settings, to, origin) {
  if (!(await allow(env, 'forgot:send', 3))) return;
  const token = await makeLink(env, 'reset');
  await sendEmail(env, {
    to, kind: 'reset', subject: `New passcode for ${settings.store_name}`,
    body: `Someone asked for a new passcode for your ${settings.store_name} admin.\n\nTap this link to make one. It works one time, for 1 hour:\n${origin}/admin/reset?key=${token}\n\nIf you did not ask, do nothing. Your passcode stays the same.`,
    record: 'A one-time passcode link was sent. The link is not kept here.',
  });
}

// Five tries in 15 minutes from one place, and a ceiling for everyone together.
const mayTry = async (env, req, what = 'door') => (await allow(env, `${what}:${clientIp(req)}`, 5)) && (await allow(env, `${what}:all`, 60));
const ready = async (env) => { try { return !!(await emailReady(env)); } catch { return false; } };

// Answers the door pages. Returns null for /admin/reset and /admin/forgot only when there is
// nothing to do, so a signed-in phone can still use a reset link.
export async function door(req, env, url, path, settings, exec) {
  const posting = req.method === 'POST';
  if (posting && !sameOrigin(req)) return new Response('Refused', { status: 403 });
  const made = await hasPasscode(env);
  if (!made && path !== '/admin/setup') return redirect('/admin/setup');
  const form = posting ? await readForm(req) : null;
  const key = String((form ? form.get('key') : url.searchParams.get('key')) || '');

  if (path === '/admin/setup') {
    if (made) return redirect('/admin/login');
    if (!key) return noLink(settings);
    if (posting && !(await mayTry(env, req, 'link'))) return setupForm(settings, key, { error: TOO_MANY, status: 429 });
    if (!(await linkWorks(env, 'setup', key))) return deadSetup(settings);
    if (!posting) return setupForm(settings, key);
    const email = String(form.get('email') || '').trim().slice(0, 120);
    const why = EMAIL.test(email) ? passcodeProblem(form) : 'That email does not look right.';
    if (why) return setupForm(settings, key, { error: why, status: 400, email });
    if (!(await takeLink(env, 'setup', key))) return deadSetup(settings);
    await setPasscode(env, String(form.get('passcode')));
    await setSetting(env, 'owner_email', email);
    await clearLinks(env);
    return redirect('/admin/start?m=welcome', [await startSession(env)]);
  }

  if (path === '/admin/forgot') {
    const on = await ready(env);
    if (!posting) return forgotForm(settings, on);
    if (!(await mayTry(env, req, 'forgot'))) return forgotForm(settings, on, { error: TOO_MANY, status: 429 });
    const typed = String(form.get('email') || '').trim().toLowerCase();
    const owner = (await getSetting(env, 'owner_email')).toLowerCase();
    // Sent after the reply, so the reply takes the same time for a right or wrong email.
    if (on && owner && typed === owner) exec.waitUntil(mailReset(env, settings, owner, url.origin).catch((e) => console.error('reset email', e.message)));
    return forgotSent(settings, on);
  }

  if (path === '/admin/reset') {
    // Its own count: wrong passcode tries must never lock her out of resetting it.
    if (posting && !(await mayTry(env, req, 'link'))) return forgotForm(settings, await ready(env), { error: TOO_MANY, status: 429 });
    if (!key || !(await linkWorks(env, 'reset', key))) return deadReset(settings);
    const resetForm = (error = '', status = 200) => door$(settings, 'New passcode', html`<h1>Make a new passcode</h1>
${note(error)}
<form method="post" action="/admin/reset"><input type="hidden" name="key" value="${key}">
${passcodeFields}
<p><button class="full">Save my new passcode</button></p></form>`, status);
    if (!posting) return resetForm();
    const why = passcodeProblem(form);
    if (why) return resetForm(why, 400);
    if (!(await takeLink(env, 'reset', key))) return deadReset(settings);
    await setPasscode(env, String(form.get('passcode')));
    await run(env, 'DELETE FROM sessions');
    await clearLinks(env);
    await run(env, "DELETE FROM rate_limits WHERE k LIKE 'door:%'");
    const owner = await getSetting(env, 'owner_email');
    if (owner) exec.waitUntil(sendEmail(env, { to: owner, kind: 'reset-done', subject: `Your ${settings.store_name} passcode was changed`, body: `The passcode for your ${settings.store_name} admin was just changed, and every phone was signed out.\n\nIf that was not you, open ${url.origin}/admin/forgot and make a new one now.` }).catch((e) => console.error('reset notice', e.message)));
    return redirect('/admin/login?m=reset');
  }

  if (path === '/admin/login') {
    if (!posting) return loginForm(settings, { done: url.searchParams.get('m') === 'reset' });
    if (!(await mayTry(env, req))) return loginForm(settings, { error: TOO_MANY, status: 429 });
    if (!(await checkPasscode(env, String(form.get('passcode') || '')))) return loginForm(settings, { error: 'That passcode is not right.', status: 403 });
    return redirect('/admin', [await startSession(env)]);
  }
  return redirect('/admin/login');
}
