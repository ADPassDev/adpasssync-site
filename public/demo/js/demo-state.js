// ADPassSync interactive demo — shared sandbox engine.
//
// Everything in the "Try it Live" demo is simulated entirely in the browser.
// No real directory is ever touched; no request leaves the page. State lives in
// localStorage so the three demo surfaces (Self-Service, Admin, Helpdesk) share
// one consistent world: a reset done on the Self-Service page shows up in the
// Admin Console's activity log. State auto-expires after a TTL and can be wiped
// from the landing page, so every visitor effectively gets a fresh sandbox.
//
// The pages render the product's own markup and stylesheets (css/portal.css,
// css/admin.css, css/helpdesk.css are copies of the product's). Wording, audit
// action names and rule IDs below follow the product so the demo reads the
// same as an installed system.
(function () {
  'use strict';

  const KEY = 'adps_demo_v2';
  const TTL_MS = 30 * 60 * 1000; // 30 minutes
  const MIN = 60 * 1000;
  const DOMAIN = 'acme.local';

  // Throwaway logins handed out on the landing page. The Admin and Helpdesk
  // sign-in screens come pre-filled with them and accept anything.
  const CREDS = {
    admin: { user: 'demo.admin', pass: 'Demo-Admin-2026' },
    helpdesk: { user: 'demo.helpdesk', pass: 'Demo-Help-2026' },
  };

  // The user the landing page nudges visitors to try first.
  const SUGGESTED = 'jchen';

  // What the dashboard's component cards report. Version and build time are
  // those of the 0.10.0 release the homepage screenshots were taken from.
  const COMPONENTS = {
    version: '0.10.0',
    built: '2026-12-06T00:57:44Z',
    relayHost: 'APP1',
    agents: ['DC1', 'DC2', 'DC3'],
  };

  // The published password rules. Fixed in the demo: the rule editor is not
  // part of it. Same rule set as the homepage's Rules screenshot.
  const POLICY = {
    minLength: 12,
    maxLength: 128,
    requireUppercase: true,
    requireLowercase: true,
    requireDigit: true,
    minClasses: 3,
    minUnique: 6,
    checkUsername: true,
    checkDictionary: true,
    checkCustomDictionary: false,
    checkKeyboard: false,
    checkRepetition: false,
    maxRepeat: 3,
    checkBreach: true,
  };

  // The product's three starting templates (Rules page). The demo lets a
  // visitor preview what each would say; nothing is published. A template
  // sets the rules below and leaves the rest (maximum length) as it is.
  const TEMPLATE_BASE = { requireUppercase: false, requireLowercase: false, requireDigit: false };
  const TEMPLATES = {
    recommended: {
      ...TEMPLATE_BASE, minLength: 15, minClasses: 0, minUnique: 0,
      checkBreach: true, checkDictionary: true, checkCustomDictionary: true,
      checkUsername: true, checkKeyboard: true, checkRepetition: true, maxRepeat: 3,
    },
    windows: {
      ...TEMPLATE_BASE, minLength: 8, minClasses: 3, minUnique: 0,
      checkBreach: false, checkDictionary: false, checkCustomDictionary: false,
      checkUsername: true, checkKeyboard: false, checkRepetition: false,
    },
    high: {
      ...TEMPLATE_BASE, minLength: 16, minClasses: 3, minUnique: 5,
      checkBreach: true, checkDictionary: true, checkCustomDictionary: true,
      checkUsername: true, checkKeyboard: true, checkRepetition: true, maxRepeat: 3,
    },
  };
  function templatePolicy(name) {
    return TEMPLATES[name] ? { ...POLICY, ...TEMPLATES[name] } : POLICY;
  }

  // A short sample standing in for the product's dictionary. Like the product,
  // a word of four or more letters is matched anywhere in the password, after
  // undoing common letter substitutions.
  const SAMPLE_WORDS = [
    'password', 'passwort', 'welcome', 'summer', 'winter', 'spring', 'autumn',
    'monkey', 'dragon', 'football', 'baseball', 'sunshine', 'princess', 'master',
    'shadow', 'superman', 'batman', 'iloveyou', 'admin', 'login', 'secret',
    'changeme', 'letmein', 'hello', 'freedom', 'whatever', 'starwars', 'computer',
    'internet', 'security', 'company', 'monday', 'friday', 'january', 'december',
    'acme',
  ];
  const SUBSTITUTIONS = { '@': 'a', '0': 'o', '1': 'l', '3': 'e', '$': 's', '5': 's', '!': 'i', '7': 't' };

  // The default security questions the product installs.
  const KBV_QUESTIONS = [
    'What is the name of your first pet?',
    'What city were you born in?',
    "What is your mother's maiden name?",
    'What was the name of your first school?',
    'What is your favorite movie?',
    'What was your first job title?',
    'What is your favorite book?',
    'What was the make of your first car?',
    'What was your childhood nickname?',
  ];
  const KBV_REQUIRED = 3;
  const KBV_MIN_ANSWER = 3;

  // English provider labels, as the product writes them to the activity log.
  const PROVIDER_NAMES = {
    totp: 'Authenticator App',
    webauthn: 'Security Key / Passkey',
    kbv: 'Security Questions',
  };

  function seedUsers() {
    return [
      { username: 'jchen',  name: 'Jane Chen',   locked: true,  factors: ['totp'] },
      { username: 'skane',  name: 'Sara Kane',   locked: false, factors: ['totp', 'webauthn'] },
      { username: 'mross',  name: 'Mike Ross',   locked: false, factors: [] },
      { username: 'twebb',  name: 'Tom Webb',    locked: false, factors: ['totp'] },
      { username: 'lpark',  name: 'Lisa Park',   locked: true,  factors: [] },
      { username: 'dgomez', name: 'Diego Gomez', locked: false, factors: ['webauthn', 'kbv'] },
    ].map((u) => ({
      ...u,
      email: u.username + '@' + DOMAIN,
      initials: u.name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase(),
    }));
  }

  function seedEvents(now) {
    const ago = (m) => now - m * MIN;
    const DAY = 24 * 60;
    const admin = CREDS.admin.user;
    const help = CREDS.helpdesk.user;
    const e = (m, action, username, ip, details, success) =>
      ({ ts: ago(m), action, username, ip, details, success: success !== false });
    return [
      e(2,   'password_reset', 'skane', '10.20.14.37', 'self-service reset via MFA'),
      e(9,   'helpdesk_login', help, '10.20.8.21', 'helpdesk login via ADPassManager'),
      e(33,  'mfa_enroll', 'twebb', '10.20.14.92', 'enrolled ' + PROVIDER_NAMES.totp),
      e(51,  'helpdesk_account_unlock', 'twebb', '10.20.8.21', 'unlocked by ' + help),
      e(64,  'reset_verify_rate_limited', 'jchen', '10.20.15.6', 'too many verification attempts', false),
      e(118, 'password_change', 'dgomez', '10.20.11.50', 'self-service change'),
      e(176, 'admin_login', admin, '10.20.0.15', 'auth_method=ad_group'),
      e(2 * DAY + 610, 'settings_update', admin, '10.20.0.15', 'Updated MFA settings'),
      e(3 * DAY + 14,  'config_policy_update', admin, '10.20.0.15', 'version 2 -> 3'),
      e(3 * DAY + 15,  'config_policy_update', admin, '10.20.0.15', 'version 1 -> 2'),
      e(3 * DAY + 16,  'settings_update', admin, '10.20.0.15', 'Updated SIEM export settings'),
    ];
  }

  function freshState(now) {
    return {
      createdAt: now,
      expiresAt: now + TTL_MS,
      users: seedUsers(),
      events: seedEvents(now),
      policy: { version: 3, updatedBy: CREDS.admin.user, updatedAt: now - (3 * 24 * 60 + 14) * MIN },
      // The components "started" a little before the visitor arrived.
      startedAt: now - 9 * MIN,
    };
  }

  function nowMs() {
    return new Date().getTime();
  }

  function load() {
    const now = nowMs();
    let state = null;
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) state = JSON.parse(raw);
    } catch (e) {
      state = null;
    }
    if (!state || !state.expiresAt || state.expiresAt < now) {
      state = freshState(now);
      save(state);
    }
    return state;
  }

  function save(state) {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {
      /* storage disabled — demo still works for the current page in memory */
    }
  }

  function reset() {
    const state = freshState(nowMs());
    save(state);
    return state;
  }

  function touch(state) {
    // Sliding expiry: any interaction extends the sandbox.
    state.expiresAt = nowMs() + TTL_MS;
    save(state);
  }

  // Accepts jchen, ACME\jchen and jchen@acme.local, as the product does.
  function normalizeUsername(raw) {
    let u = String(raw || '').trim().toLowerCase();
    const slash = u.lastIndexOf('\\');
    if (slash >= 0) u = u.slice(slash + 1);
    const at = u.indexOf('@');
    if (at >= 0) u = u.slice(0, at);
    return u;
  }

  function getUser(state, username) {
    const u = normalizeUsername(username);
    return state.users.find((x) => x.username === u) || null;
  }

  function findUsers(state, query) {
    const q = (query || '').trim().toLowerCase();
    if (!q) return state.users.slice();
    return state.users.filter(
      (u) =>
        u.username.includes(q) ||
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q),
    );
  }

  // A stable fake workstation address per user, for the log's Source IP column.
  function userIp(username) {
    let h = 0;
    for (let i = 0; i < username.length; i++) h = (h * 31 + username.charCodeAt(i)) % 2000;
    return '10.20.' + (10 + (h % 8)) + '.' + (20 + (h % 200));
  }

  function logEvent(state, evt) {
    state.events.unshift({
      ts: nowMs(),
      success: true,
      ip: userIp(evt.username),
      ...evt,
    });
    state.events = state.events.slice(0, 60);
  }

  // Mutations return the updated state (already saved).

  // opts: { by } when a helpdesk operator did it, { change: true } for a
  // change with the current password rather than a reset.
  function resetPassword(state, username, opts) {
    const u = getUser(state, username);
    if (!u) return state;
    opts = opts || {};
    if (opts.by) {
      // Like the product: a helpdesk reset also clears the lockout.
      u.locked = false;
      logEvent(state, {
        action: 'helpdesk_password_reset',
        username: u.username,
        ip: '10.20.8.21',
        details: 'reset by ' + opts.by + ', temp password issued, force change at next logon',
      });
    } else if (opts.change) {
      logEvent(state, { action: 'password_change', username: u.username, details: 'self-service change' });
    } else {
      u.locked = false;
      logEvent(state, { action: 'password_reset', username: u.username, details: 'self-service reset via MFA' });
    }
    touch(state);
    return state;
  }

  function unlockAccount(state, username, opts) {
    const u = getUser(state, username);
    if (!u) return state;
    u.locked = false;
    if (opts && opts.by) {
      logEvent(state, {
        action: 'helpdesk_account_unlock', username: u.username, ip: '10.20.8.21',
        details: 'unlocked by ' + opts.by,
      });
    } else {
      logEvent(state, { action: 'account_unlock', username: u.username, details: 'self-service unlock via MFA' });
    }
    touch(state);
    return state;
  }

  function enrollFactor(state, username, provider) {
    const u = getUser(state, username);
    if (!u) return state;
    if (u.factors.indexOf(provider) < 0) u.factors.push(provider);
    if (provider === 'kbv') {
      logEvent(state, { action: 'kbv_enroll', username: u.username, details: 'enrolled security questions' });
    } else {
      logEvent(state, {
        action: 'mfa_enroll', username: u.username,
        details: 'enrolled ' + (PROVIDER_NAMES[provider] || provider),
      });
    }
    touch(state);
    return state;
  }

  // Helpdesk "Force MFA": clears the enrolled factors. Returns how many.
  function clearFactors(state, username, by) {
    const u = getUser(state, username);
    if (!u) return 0;
    const removed = u.factors.length;
    u.factors = [];
    logEvent(state, {
      action: 'helpdesk_force_mfa', username: u.username, ip: '10.20.8.21',
      details: 'MFA enrollment cleared by ' + by + ' (' + removed + ' factor(s) removed)',
    });
    touch(state);
    return removed;
  }

  function logSignIn(state, role) {
    if (role === 'admin') {
      logEvent(state, { action: 'admin_login', username: CREDS.admin.user, ip: '10.20.0.15', details: 'auth_method=ad_group' });
    } else {
      logEvent(state, { action: 'helpdesk_login', username: CREDS.helpdesk.user, ip: '10.20.8.21', details: 'helpdesk login via ADPassManager' });
    }
    touch(state);
    return state;
  }

  // The requirement list users see, in the product's order. `key` is the
  // message key in locales/*.json; `n` fills its {{.N}}. Without an argument
  // it lists the published rules.
  function requirements(p) {
    p = p || POLICY;
    const out = [];
    if (p.minLength > 0) out.push({ id: 'min_length', n: p.minLength });
    if (p.maxLength > 0) out.push({ id: 'max_length', n: p.maxLength });
    if (p.requireUppercase) out.push({ id: 'require_uppercase' });
    if (p.requireLowercase) out.push({ id: 'require_lowercase' });
    if (p.requireDigit) out.push({ id: 'require_digit' });
    if (p.minClasses >= 2) out.push({ id: 'min_char_classes', n: p.minClasses });
    if (p.minUnique > 1) out.push({ id: 'min_unique_chars', n: p.minUnique });
    if (p.checkUsername) out.push({ id: 'contains_username' });
    if (p.checkDictionary) out.push({ id: 'dictionary' });
    if (p.checkCustomDictionary) out.push({ id: 'custom_dictionary' });
    if (p.checkKeyboard) out.push({ id: 'keyboard_pattern' });
    if (p.checkRepetition) out.push({ id: 'repetition', n: p.maxRepeat });
    if (p.checkBreach) out.push({ id: 'breach_database' });
    return out.map((r) => ({ ...r, key: 'policy.rule.' + r.id }));
  }

  // The rules "in plain words", built the way the product builds the summary.
  // Returns parts: [{ text, bold }]. Without an argument it describes the
  // published rules.
  function policySummary(p) {
    p = p || POLICY;
    const parts = [];
    const text = (t) => parts.push({ text: t, bold: false });
    const bold = (t) => parts.push({ text: t, bold: true });
    const join = (words, conj) => {
      if (words.length < 2) return words.join('');
      if (words.length === 2) return words[0] + ' ' + conj + ' ' + words[1];
      return words.slice(0, -1).join(', ') + ' ' + conj + ' ' + words[words.length - 1];
    };

    text('Passwords need ');
    bold('at least ' + p.minLength + ' characters');
    const types = [];
    if (p.requireUppercase) types.push('an uppercase letter');
    if (p.requireLowercase) types.push('a lowercase letter');
    if (p.requireDigit) types.push('a digit');
    if (p.minClasses >= 2) {
      text(' and ');
      bold(p.minClasses + ' of the 4 character types');
      if (types.length) text(', including ' + join(types, 'and'));
    } else if (types.length) {
      text(' and ');
      bold(join(types, 'and'));
    }
    if (p.minUnique > 1) {
      text(', with at least ');
      bold(p.minUnique + ' different characters');
    }
    text('.');

    const contains = [];
    if (p.checkDictionary) contains.push('a common word');
    if (p.checkCustomDictionary) contains.push('a word your organization blocked');
    if (p.checkUsername) contains.push("the user's name");
    if (p.checkKeyboard) contains.push('a keyboard pattern like qwerty');
    const clauses = [];
    if (p.checkBreach) clauses.push({ text: 'be a known breached password', bold: true });
    if (contains.length) clauses.push({ text: 'contain ' + join(contains, 'or'), bold: false });
    if (clauses.length) {
      text(" They can't ");
      clauses.forEach((c, i) => {
        if (i > 0) text(i === clauses.length - 1 ? ' or ' : ', ');
        parts.push(c);
      });
      text('.');
    }
    if (p.checkRepetition) text(' No character may appear more than ' + p.maxRepeat + ' times in a row.');
    // The demo's reset flow checks the rules, so "apply to resets" is on.
    text(' ');
    bold('Resets are checked too.');
    return parts;
  }

  // Checks a password against the published rules. The messages are the
  // product's. The breached-password rule is never run here: that check needs
  // the installed product's offline list, so it is reported as skipped.
  // Returns { allowed, violations: [{ rule_id, message }], skipped: [{ rule_id, reason }] }.
  function checkPassword(pw, username) {
    pw = pw || '';
    const p = POLICY;
    const violations = [];
    const fail = (rule_id, message) => violations.push({ rule_id, message });
    const chars = Array.from(pw);

    if (chars.length < p.minLength) {
      fail('min_length', 'Password must be at least ' + p.minLength + ' characters (currently ' + chars.length + ')');
    }
    if (chars.length > p.maxLength) {
      fail('max_length', 'Password must be at most ' + p.maxLength + ' characters');
    }
    const has = {
      uppercase: /\p{Lu}/u.test(pw),
      lowercase: /\p{Ll}/u.test(pw),
      digit: /\p{Nd}/u.test(pw),
      special: /[^\p{L}\p{Nd}]/u.test(pw),
    };
    if (p.requireUppercase && !has.uppercase) fail('require_uppercase', 'Password must contain at least one uppercase character');
    if (p.requireLowercase && !has.lowercase) fail('require_lowercase', 'Password must contain at least one lowercase character');
    if (p.requireDigit && !has.digit) fail('require_digit', 'Password must contain at least one digit character');
    const classes = Object.keys(has).filter((k) => has[k]).length;
    if (p.minClasses >= 2 && classes < p.minClasses) {
      fail('min_char_classes', 'Password must contain at least ' + p.minClasses +
        ' character classes (uppercase, lowercase, digit, special); found ' + classes);
    }
    const unique = new Set(chars).size;
    if (p.minUnique > 1 && unique < p.minUnique) {
      fail('min_unique_chars', 'Password must contain at least ' + p.minUnique + ' unique characters (found ' + unique + ')');
    }
    const lower = pw.toLowerCase();
    const uname = normalizeUsername(username);
    if (p.checkUsername && uname.length >= 3 && lower.includes(uname)) {
      fail('contains_username', 'Password must not contain your username');
    }
    if (p.checkDictionary) {
      const normalized = Array.from(lower).map((c) => SUBSTITUTIONS[c] || c).join('');
      if (SAMPLE_WORDS.some((w) => normalized.includes(w) || lower.includes(w))) {
        fail('dictionary', 'Password contains a common dictionary word');
      }
    }
    const skipped = [];
    if (p.checkBreach) {
      skipped.push({ rule_id: 'breach_database', reason: 'breached passwords (no list is loaded in the online demo)' });
    }
    return { allowed: violations.length === 0, violations, skipped };
  }

  function generateOtp(seed) {
    // Deterministic 6-digit code so the UI can both display and verify it
    // without any real TOTP. Re-rolls when `seed` changes.
    let h = 0;
    const s = String(seed || nowMs());
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1000000;
    return String(h).padStart(6, '0');
  }

  // A temporary password in the shape the helpdesk portal issues: 16
  // characters from unambiguous sets, at least one of each class.
  function tempPassword() {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ', lower = 'abcdefghjkmnpqrstuvwxyz';
    const digits = '23456789', special = '!@#$%&*+-=';
    const all = upper + lower + digits + special;
    const rnd = new Uint32Array(32);
    crypto.getRandomValues(rnd);
    let i = 0;
    const pick = (set) => set[rnd[i++] % set.length];
    const out = [pick(upper), pick(lower), pick(digits), pick(special)];
    while (out.length < 16) out.push(pick(all));
    for (let j = out.length - 1; j > 0; j--) {
      const k = rnd[i++] % (j + 1);
      const t = out[j]; out[j] = out[k]; out[k] = t;
    }
    return out.join('');
  }

  const pad = (n) => String(n).padStart(2, '0');
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // "4 Dec 2026 15:51 UTC": how the console shows when something happened.
  function displayTime(ts) {
    const d = new Date(ts);
    return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear() + ' ' +
      pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ' UTC';
  }

  // "2026-12-04 15:51:07": the activity log's timestamp column.
  function logTime(ts) {
    const d = new Date(ts);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' +
      pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
  }

  // "9m", "2h 5m", "3d 4h 12m": uptimes on the dashboard.
  function formatDuration(ms) {
    const mins = Math.max(0, Math.floor(ms / MIN));
    const d = Math.floor(mins / 1440), h = Math.floor(mins / 60) % 24, m = mins % 60;
    if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
    if (h > 0) return h + 'h ' + m + 'm';
    return m + 'm';
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // One toast element per page (#toast, styled by demo.css).
  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  window.Demo = {
    DOMAIN,
    CREDS,
    SUGGESTED,
    COMPONENTS,
    POLICY,
    templatePolicy,
    KBV_QUESTIONS,
    KBV_REQUIRED,
    KBV_MIN_ANSWER,
    PROVIDER_NAMES,
    load,
    save,
    reset,
    touch,
    now: nowMs,
    normalizeUsername,
    getUser,
    findUsers,
    logEvent,
    resetPassword,
    unlockAccount,
    enrollFactor,
    clearFactors,
    logSignIn,
    requirements,
    policySummary,
    checkPassword,
    generateOtp,
    tempPassword,
    displayTime,
    logTime,
    formatDuration,
    esc,
    toast,
  };
})();
