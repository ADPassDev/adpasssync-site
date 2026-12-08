// Self-Service Portal demo.
//
// Renders the product's portal pages (templates/reset/*.html) with its own
// markup, class names and text. The text comes from the product's locale
// files (locales/*.json), so the language links in the footer work as they do
// in the product. Each flow mutates the shared sandbox via window.Demo, so
// actions show up in the Admin Console and Helpdesk demos.
//
// Anything inside a .demo-hint box is the demo talking, not the product.
(function () {
  'use strict';

  var esc = Demo.esc;
  var state = Demo.load();
  var viewEl = document.getElementById('view');
  var navEl = document.getElementById('nav');
  var langsEl = document.getElementById('langs');

  // ---- Text -------------------------------------------------------------
  var LOCALES = [
    ['en', 'English'], ['de', 'Deutsch'], ['es', 'Español'], ['fr', 'Français'], ['it', 'Italiano'],
    ['ja', '日本語'], ['tr', 'Türkçe'], ['zh-Hans', '简体中文'], ['zh-Hant', '繁體中文'],
  ];
  var LANG_KEY = 'adps_demo_lang';
  var lang = 'en';
  var strings = {};   // current language
  var english = {};   // fallback
  var cache = {};

  // T returns the message for key with {{.Name}} placeholders filled in.
  // Callers escape the result before putting it in HTML.
  function T(key, params) {
    var s = strings[key] != null ? strings[key] : (english[key] != null ? english[key] : key);
    return s.replace(/\{\{\.(\w+)\}\}/g, function (m, name) {
      return params && params[name] != null ? String(params[name]) : '';
    });
  }
  function t(key, params) { return esc(T(key, params)); }

  function loadLocale(code) {
    if (cache[code]) return Promise.resolve(cache[code]);
    return fetch('locales/' + code + '.json')
      .then(function (r) {
        if (!r.ok) throw new Error('status ' + r.status);
        return r.json();
      })
      .then(function (data) { cache[code] = data; return data; });
  }

  function setLanguage(code) {
    return loadLocale(code).then(function (data) {
      lang = code;
      strings = data;
      try { localStorage.setItem(LANG_KEY, code); } catch (e) {}
      document.documentElement.lang = code;
      renderChrome();
      if (rerender) rerender();
    });
  }

  // ---- Layout chrome: nav, subtitle, footer -------------------------------
  var NAV = [['home', 'nav.home'], ['reset', 'nav.reset'], ['change', 'nav.change'],
             ['unlock', 'nav.unlock'], ['enroll', 'nav.enroll']];
  var activeNav = 'home';
  var rerender = null;

  function renderChrome() {
    document.getElementById('subtitle').textContent = T('layout.subtitle_default');
    document.getElementById('footer-text').textContent = T('layout.footer_default');
    navEl.innerHTML = NAV.map(function (n) {
      return '<a href="#' + n[0] + '" class="nav-link' + (n[0] === activeNav ? ' active' : '') + '">' + t(n[1]) + '</a>';
    }).join('\n');
    langsEl.setAttribute('aria-label', T('lang.label'));
    langsEl.innerHTML = LOCALES.map(function (l) {
      return '<button type="button" class="lang-link' + (l[0] === lang ? ' active' : '') + '" data-lang="' + l[0] +
        '" lang="' + l[0] + '">' + esc(l[1]) + '</button>';
    }).join('\n');
  }

  langsEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-lang]');
    if (b && b.getAttribute('data-lang') !== lang) setLanguage(b.getAttribute('data-lang'));
  });

  // show puts a page in the card. `again` re-renders it after a language change.
  function show(nav, html, again) {
    activeNav = nav;
    rerender = again;
    renderChrome();
    viewEl.innerHTML = html;
    var first = viewEl.querySelector('[autofocus]');
    if (first) first.focus();
  }

  function $(id) { return document.getElementById(id); }
  function on(id, type, fn) { var el = $(id); if (el) el.addEventListener(type, fn); }
  function onSubmit(id, fn) {
    on(id, 'submit', function (e) { e.preventDefault(); fn(e); });
  }
  function alertBox(kind, html) { return html ? '<div class="alert alert-' + kind + '">' + html + '</div>' : ''; }

  // ---- Demo hints ---------------------------------------------------------
  function hint(html, cls) { return '<div class="demo-hint' + (cls ? ' ' + cls : '') + '">' + html + '</div>'; }

  // Clickable list of the sandbox accounts; a click fills `inputId`.
  function accountsHint(inputId, lead, filter) {
    var users = state.users.filter(filter || function () { return true; });
    return hint(lead + '<div class="demo-chips">' + users.map(function (u) {
      var notes = [];
      if (u.locked) notes.push('locked');
      if (!u.factors.length) notes.push('no MFA');
      return '<button type="button" class="demo-chip" data-fill="' + inputId + '" data-value="' + esc(u.username) + '">' +
        esc(u.username) + (notes.length ? ' <small>' + notes.join(', ') + '</small>' : '') + '</button>';
    }).join('') + '</div>');
  }
  viewEl.addEventListener('click', function (e) {
    var chip = e.target.closest('[data-fill]');
    if (!chip) return;
    var input = $(chip.getAttribute('data-fill'));
    if (input && !input.readOnly) { input.value = chip.getAttribute('data-value'); input.focus(); }
  });

  var NOT_SANDBOX = 'That is not one of the sandbox accounts. Pick one from the list below.';

  function codeFor(user) { return Demo.generateOtp(user.username + '|' + state.createdAt); }

  function steps(done, active) {
    var keys = ['steps.identify', 'steps.verify', 'steps.reset'];
    return '<div class="step-indicator">' + keys.map(function (k, i) {
      var cls = i < done ? ' done' : (i === active ? ' active' : '');
      return '<span class="step' + cls + '">' + t(k) + '</span>';
    }).join('') + '</div>';
  }

  // ---- Home: the tiles layout (landing_tiles.html) ---------------------------
  var SVG = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"';
  var TILE_ICONS = {
    reset: '<path d="M12 2L21 6.5V12C21 17.5 17 21.5 12 22.5C7 21.5 3 17.5 3 12V6.5L12 2Z"/><circle cx="12" cy="12" r="2"/><path d="M12 14V17"/><path d="M14 12H17"/>',
    change: '<path d="M8 16.5A5.5 5.5 0 0 1 16 10"/><path d="M14.5 10L17 7.5L17 11.5"/><path d="M16 7.5A5.5 5.5 0 0 1 8 14"/><path d="M9.5 14L7 16.5L7 12.5"/>',
    unlock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0"/><circle cx="12" cy="16" r="1"/>',
    enroll: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M12 17h.01"/><path d="M9 3h6"/><path d="M18 8l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2"/>',
  };

  function viewHome() {
    show('home',
      '<div class="tiles-grid">' +
      ['reset', 'change', 'unlock', 'enroll'].map(function (k) {
        return '<a href="#' + k + '" class="tile">' +
          '<div class="tile-icon"><svg ' + SVG + '>' + TILE_ICONS[k] + '</svg></div>' +
          '<h3>' + t('tiles.' + k + '.title') + '</h3>' +
          '<p>' + t('tiles.' + k + '.desc') + '</p></a>';
      }).join('') +
      '</div>',
      viewHome);
  }

  // ---- Reset Password: identify -> verify -> password -> success -------------
  function viewIdentify(error, username) {
    show('reset',
      steps(0, 0) +
      alertBox('error', error) +
      '<form id="f">' +
        '<div class="form-group">' +
          '<label for="username">' + t('common.username') + '</label>' +
          '<input type="text" id="username" name="username" placeholder="' + t('common.username_ph') + '" value="' + esc(username || '') + '" autocomplete="off" autofocus>' +
          '<p class="form-help">' + t('identify.help') + '</p>' +
        '</div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + t('common.continue') + '</button>' +
      '</form>' +
      accountsHint('username', 'There is no real directory here. Use one of the sandbox accounts:'),
      function () { viewIdentify(error, $('username') ? $('username').value : username); });
    onSubmit('f', function () {
      var name = $('username').value.trim();
      if (!name) return viewIdentify(t('err.username_required'));
      var u = Demo.getUser(state, name);
      if (!u) return viewIdentify(esc(NOT_SANDBOX), name);
      viewVerify(u.username);
    });
  }

  // How the verify pages explain which code to type.
  function verifyHint(u) {
    if (u.factors.indexOf('totp') >= 0) {
      return hint('No code is sent anywhere. ' + esc(u.name) + '’s authenticator app would show ' +
        '<code class="demo-code">' + codeFor(u) + '</code> right now.');
    }
    if (u.factors.length) {
      return hint(esc(u.name) + ' has no authenticator app enrolled, only: ' +
        esc(u.factors.map(function (f) { return Demo.PROVIDER_NAMES[f]; }).join(', ')) +
        '. Use the matching link under the button.');
    }
    return hint(esc(u.name) + ' has not enrolled a verification method, so no code will be accepted. ' +
      'Follow <strong>' + t('verify.help_enroll_link') + '</strong> above first.');
  }

  function viewVerify(username, error) {
    var u = Demo.getUser(state, username);
    show('reset',
      steps(1, 1) +
      alertBox('error', error) +
      '<p class="verify-prompt">' + t('verify.prompt', { Username: u.username }) + '</p>' +
      '<form id="f">' +
        '<div class="form-group">' +
          '<label for="mfa_code">' + t('verify.code_label') + '</label>' +
          '<input type="text" id="mfa_code" name="mfa_code" placeholder="' + t('common.code_ph') + '" autocomplete="one-time-code" inputmode="numeric" autofocus>' +
          '<p class="form-help">' + t('verify.help_code') + ' ' + t('verify.help_enroll_q') +
            ' <a href="#enroll" id="enroll-link">' + t('verify.help_enroll_link') + '</a>.</p>' +
        '</div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + t('verify.button') + '</button>' +
      '</form>' +
      '<div class="webauthn-option" style="text-align:center; margin-top:1rem;">' +
        '<button type="button" id="wa-verify" class="btn-link">' + t('verify.use_passkey') + '</button>' +
      '</div>' +
      '<div style="text-align:center; margin-top:0.75rem;">' +
        '<button type="button" id="kbv-link" class="btn-link">' + t('verify.kbv_instead') + '</button>' +
      '</div>' +
      verifyHint(u),
      function () { viewVerify(username, error); });

    on('enroll-link', 'click', function (e) { e.preventDefault(); viewEnroll({ username: u.username, locked: true }); });
    onSubmit('f', function () {
      var code = $('mfa_code').value.trim();
      if (!code) return viewVerify(username, t('err.code_required'));
      if (u.factors.indexOf('totp') < 0 || code !== codeFor(u)) return viewVerify(username, t('err.invalid_code'));
      viewPassword(u.username);
    });
    on('wa-verify', 'click', function () {
      if (u.factors.indexOf('webauthn') < 0) return viewVerify(username, t('verify.wa_none'));
      Demo.toast('Demo: the browser’s security-key prompt is simulated');
      viewPassword(u.username);
    });
    on('kbv-link', 'click', function () {
      if (u.factors.indexOf('kbv') < 0) return viewVerify(username, t('err.kbv_not_enrolled'));
      viewKbvVerify(u.username, 1);
    });
  }

  // Security questions, one at a time (kbv_verify.html).
  function viewKbvVerify(username, number) {
    var total = Demo.KBV_REQUIRED;
    show('reset',
      steps(1, 1) +
      '<h3>' + t('kbv.question_of', { Number: number, Total: total }) + '</h3>' +
      '<p class="verify-prompt">' + t('kbv.answer_prompt', { Username: username }) + '</p>' +
      '<form id="f">' +
        '<div class="form-group">' +
          '<label for="answer">' + esc(Demo.KBV_QUESTIONS[(number - 1) * 2]) + '</label>' +
          '<input type="text" id="answer" name="answer" placeholder="' + t('kbv.answer_ph') + '" autocomplete="off" autofocus required>' +
          '<p class="form-help">' + t('kbv.answer_help') + '</p>' +
        '</div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + t('kbv.submit') + '</button>' +
      '</form>' +
      hint('The sandbox has no stored answers: any answer is accepted.'),
      function () { viewKbvVerify(username, number); });
    onSubmit('f', function () {
      if (number < total) viewKbvVerify(username, number + 1);
      else viewPassword(username);
    });
  }

  // The requirement checklist both password forms show. Items start neutral
  // and turn to pass or fail as the user types, as in the product.
  function requirementsBlock() {
    return '<div class="password-rules" id="policy-rules">' +
      '<p><strong>' + t('common.password_requirements') + '</strong></p>' +
      '<ul class="policy-checklist">' +
      Demo.requirements().map(function (r) {
        return '<li data-rule="' + r.id + '"><span class="rule-icon"></span> ' + t(r.key, { N: r.n }) + '</li>';
      }).join('') +
      '</ul></div>';
  }
  function rulesHint() {
    return hint('Two rules differ here from an installed system: the dictionary rule uses a short sample word list, ' +
      'and the breached-password rule is <strong>not checked in the online demo</strong>, so it stays unmarked. ' +
      'The product checks it against an offline list on your own domain controllers ' +
      '(<a href="/#contact">download to try</a>).');
  }
  function wireChecklist(inputId, usernameOf) {
    var input = $(inputId);
    if (!input) return;
    input.addEventListener('input', function () {
      var pw = input.value;
      if (pw.length < 2) return;
      var res = Demo.checkPassword(pw, usernameOf());
      var failed = {}, skipped = {};
      res.violations.forEach(function (v) { failed[v.rule_id] = true; });
      res.skipped.forEach(function (s) { skipped[s.rule_id] = true; });
      [].forEach.call(document.querySelectorAll('#policy-rules li[data-rule]'), function (li) {
        var rule = li.getAttribute('data-rule');
        li.className = skipped[rule] ? '' : (failed[rule] ? 'rule-fail' : 'rule-pass');
      });
    });
  }
  function violationsBox(violations) {
    if (!violations || !violations.length) return '';
    return '<div class="alert alert-error"><ul class="violation-list">' +
      violations.map(function (v) { return '<li>' + esc(v.message) + '</li>'; }).join('') + '</ul></div>';
  }

  function viewPassword(username, error, violations) {
    show('reset',
      steps(2, 2) +
      alertBox('error', error) +
      '<p class="verify-prompt">' + t('password.prompt', { Username: username }) + '</p>' +
      '<form id="f">' +
        '<div class="form-group">' +
          '<label for="new_password">' + t('password.new') + '</label>' +
          '<input type="password" id="new_password" name="new_password" autofocus autocomplete="new-password">' +
        '</div>' +
        '<div class="form-group">' +
          '<label for="confirm_password">' + t('password.confirm') + '</label>' +
          '<input type="password" id="confirm_password" name="confirm_password" autocomplete="new-password">' +
        '</div>' +
        requirementsBlock() +
        violationsBox(violations) +
        '<button type="submit" class="btn btn-primary btn-full">' + t('password.button') + '</button>' +
      '</form>' +
      rulesHint(),
      function () { viewPassword(username, error, violations); });
    wireChecklist('new_password', function () { return username; });
    onSubmit('f', function () {
      var pw = $('new_password').value;
      if (!pw) return viewPassword(username, t('err.password_empty'));
      if (pw !== $('confirm_password').value) return viewPassword(username, t('err.passwords_mismatch'));
      var res = Demo.checkPassword(pw, username);
      if (!res.allowed) return viewPassword(username, t('err.policy_failed'), res.violations);
      state = Demo.load();
      Demo.resetPassword(state, username);
      viewSuccess(username);
    });
  }

  function viewSuccess(username) {
    show('reset',
      steps(3, -1) +
      '<div class="success-message">' +
        '<div class="success-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 12l3 3 5-5"/></svg></div>' +
        '<h3>' + t('success.heading') + '</h3>' +
        '<p>' + t('success.body', { Username: username }) + '</p>' +
        '<p class="success-detail">' + t('success.detail') + '</p>' +
      '</div>' +
      '<a href="#home" class="btn btn-full" style="text-align: center;">' + t('common.done') + '</a>' +
      hint('Nothing left your browser, but the sandbox recorded the reset. See it in the ' +
        '<a href="admin.html#audit">Admin Console’s activity log</a> or look the user up in the ' +
        '<a href="helpdesk.html">Helpdesk portal</a>.'),
      function () { viewSuccess(username); });
  }

  // ---- Change Password (change.html) ----------------------------------------
  function viewChange(opts) {
    opts = opts || {};
    show('change',
      '<h3>' + t('change.heading') + '</h3>' +
      alertBox('success', opts.success) +
      alertBox('error', opts.error) +
      '<p class="form-help">' + t('change.help') + '</p>' +
      '<form id="f">' +
        '<div class="form-group">' +
          '<label for="username">' + t('common.username') + '</label>' +
          '<input type="text" id="username" name="username" placeholder="' + t('common.username_ph') + '" value="' + esc(opts.username || '') + '" autocomplete="off" autofocus>' +
        '</div>' +
        '<div class="form-group">' +
          '<label for="current_password">' + t('change.current') + '</label>' +
          '<input type="password" id="current_password" name="current_password" autocomplete="off">' +
        '</div>' +
        '<div class="form-group">' +
          '<label for="new_password">' + t('change.new') + '</label>' +
          '<input type="password" id="new_password" name="new_password" autocomplete="new-password">' +
        '</div>' +
        '<div class="form-group">' +
          '<label for="confirm_password">' + t('change.confirm') + '</label>' +
          '<input type="password" id="confirm_password" name="confirm_password" autocomplete="new-password">' +
        '</div>' +
        requirementsBlock() +
        violationsBox(opts.violations) +
        '<button type="submit" class="btn btn-primary btn-full">' + t('change.button') + '</button>' +
      '</form>' +
      accountsHint('username', 'Use a sandbox account. Any current password is accepted:') +
      rulesHint(),
      function () { viewChange(opts); });
    wireChecklist('new_password', function () { return $('username').value; });
    onSubmit('f', function () {
      var name = $('username').value.trim();
      var cur = $('current_password').value, pw = $('new_password').value, pw2 = $('confirm_password').value;
      if (!name || !cur || !pw || !pw2) return viewChange({ error: t('err.all_fields_required'), username: name });
      var u = Demo.getUser(state, name);
      if (!u) return viewChange({ error: esc(NOT_SANDBOX), username: name });
      if (pw !== pw2) return viewChange({ error: t('err.new_passwords_mismatch'), username: name });
      var res = Demo.checkPassword(pw, u.username);
      if (!res.allowed) return viewChange({ error: t('err.policy_failed'), violations: res.violations, username: name });
      state = Demo.load();
      Demo.resetPassword(state, u.username, { change: true });
      Demo.toast('Sandbox updated: the change is in the Admin Console’s activity log');
      viewChange({ success: t('change.success') });
    });
  }

  // ---- Unlock Account (unlock.html) -----------------------------------------
  function viewUnlock(opts) {
    opts = opts || {};
    show('unlock',
      '<h3>' + t('unlock.heading') + '</h3>' +
      alertBox('success', opts.success) +
      alertBox('error', opts.error) +
      '<p class="form-help">' + t('unlock.help') + '</p>' +
      '<form id="f">' +
        '<div class="form-group">' +
          '<label for="username">' + t('common.username') + '</label>' +
          '<input type="text" id="username" name="username" placeholder="' + t('common.username_ph') + '" value="' + esc(opts.username || '') + '" autocomplete="off" autofocus>' +
        '</div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + t('common.continue') + '</button>' +
      '</form>' +
      accountsHint('username', 'Use a sandbox account. The ones marked locked are locked out right now:'),
      function () { viewUnlock(opts); });
    onSubmit('f', function () {
      var name = $('username').value.trim();
      if (!name) return viewUnlock({ error: t('err.username_required') });
      var u = Demo.getUser(state, name);
      if (!u) return viewUnlock({ error: esc(NOT_SANDBOX), username: name });
      viewUnlockVerify(u.username);
    });
  }

  function viewUnlockVerify(username, error) {
    var u = Demo.getUser(state, username);
    function unlock() {
      state = Demo.load();
      Demo.unlockAccount(state, username);
      Demo.toast('Sandbox updated: ' + username + ' is unlocked');
      viewUnlock({ success: t('unlock.success') });
    }
    show('unlock',
      '<h3>' + t('unlock.heading') + '</h3>' +
      alertBox('error', error) +
      '<p class="verify-prompt">' + t('unlock.verify_prompt', { Username: username }) + '</p>' +
      '<form id="f">' +
        '<div class="form-group">' +
          '<label for="mfa_code">' + t('verify.code_label') + '</label>' +
          '<input type="text" id="mfa_code" name="mfa_code" placeholder="' + t('common.code_ph') + '" autofocus autocomplete="one-time-code" inputmode="numeric">' +
        '</div>' +
        '<button type="submit" class="btn btn-primary btn-full">' + t('unlock.button') + '</button>' +
      '</form>' +
      '<div class="webauthn-option" style="text-align:center; margin-top:1rem;">' +
        '<button type="button" id="wa-verify" class="btn-link">' + t('verify.use_passkey') + '</button>' +
      '</div>' +
      (u.factors.length ? verifyHint(u) : hint(esc(u.name) + ' has not enrolled a verification method, so no code ' +
        'will be accepted. Enroll one under <a href="#enroll">' + t('nav.enroll') + '</a> first, or unlock the ' +
        'account from the <a href="helpdesk.html">Helpdesk portal</a>.')),
      function () { viewUnlockVerify(username, error); });
    onSubmit('f', function () {
      var code = $('mfa_code').value.trim();
      if (!code) return viewUnlockVerify(username, t('err.code_required'));
      if (u.factors.indexOf('totp') < 0 || code !== codeFor(u)) return viewUnlockVerify(username, t('err.invalid_code'));
      unlock();
    });
    on('wa-verify', 'click', function () {
      if (u.factors.indexOf('webauthn') < 0) return viewUnlockVerify(username, t('verify.wa_none'));
      Demo.toast('Demo: the browser’s security-key prompt is simulated');
      unlock();
    });
  }

  // ---- Enroll MFA (enroll.html and the per-method pages) --------------------
  var PROVIDERS = ['totp', 'webauthn', 'kbv'];
  var PROVIDER_ICONS = {
    totp: '<circle cx="8" cy="15" r="4"/><path d="M12 15h6"/><path d="M18 12v6"/><path d="M10.5 11.5L16 6"/><path d="M14 6h2v2"/>',
    webauthn: '<path d="M2 18v3h3l2.5-2.5"/><path d="M14.5 9.5a3.5 3.5 0 1 0-4.95 3.18L5 17.5"/><circle cx="14.5" cy="6" r="1"/>',
    kbv: '<circle cx="12" cy="12" r="10"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1 .9-1 1.7"/><path d="M12 17h.01"/>',
  };

  function viewEnroll(opts) {
    opts = opts || {};
    show('enroll',
      '<h3>' + t('enroll.heading') + '</h3>' +
      alertBox('success', opts.success) +
      alertBox('error', opts.error) +
      '<div class="enroll-section">' +
        '<h4>' + t('enroll.available') + '</h4>' +
        '<p class="form-help">' + t('enroll.help') + '</p>' +
        '<form id="f">' +
          '<div class="provider-grid">' +
          PROVIDERS.map(function (p) {
            return '<label class="provider-card">' +
              '<input type="radio" name="provider" value="' + p + '"' + (opts.provider === p ? ' checked' : '') + '>' +
              '<div class="provider-info">' +
                '<span class="provider-icon"><svg ' + SVG + '>' + PROVIDER_ICONS[p] + '</svg></span>' +
                '<span class="provider-name">' + t('provider.' + p + '.name') + '</span>' +
                '<span class="provider-desc">' + t('provider.' + p + '.desc') + '</span>' +
              '</div></label>';
          }).join('') +
          '</div>' +
          '<div class="form-group" style="margin-top: 1rem;">' +
            '<label for="enroll_username">' + t('common.username') + '</label>' +
            '<input type="text" id="enroll_username" name="username" placeholder="' + t('common.username_ph') + '" value="' + esc(opts.username || '') + '"' + (opts.username && opts.locked ? ' readonly' : '') + ' autocomplete="off">' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="enroll_password">' + t('enroll.current_password') + '</label>' +
            '<input type="password" id="enroll_password" name="password" placeholder="' + t('enroll.current_password_ph') + '" autocomplete="off">' +
            '<p class="form-help">' + t('enroll.password_help') + '</p>' +
          '</div>' +
          '<button type="submit" class="btn btn-primary btn-full">' + t('enroll.begin') + '</button>' +
        '</form>' +
      '</div>' +
      accountsHint('enroll_username', 'Use a sandbox account. Any current password is accepted:'),
      function () { viewEnroll(opts); });
    onSubmit('f', function () {
      var picked = viewEl.querySelector('input[name="provider"]:checked');
      var provider = picked ? picked.value : '';
      var name = $('enroll_username').value.trim();
      var keep = { username: name, provider: provider, locked: opts.locked };
      if (!name || !provider) return viewEnroll(Object.assign(keep, { error: t('err.username_provider_required') }));
      if (!$('enroll_password').value) return viewEnroll(Object.assign(keep, { error: t('err.enroll_password_required') }));
      var u = Demo.getUser(state, name);
      if (!u) return viewEnroll(Object.assign(keep, { error: esc(NOT_SANDBOX) }));
      if (provider === 'totp') viewEnrollTotp(u.username, newSecret());
      else if (provider === 'webauthn') viewEnrollWebauthn(u.username);
      else viewEnrollKbv(u.username);
    });
  }

  function finishEnroll(username, provider) {
    state = Demo.load();
    Demo.enrollFactor(state, username, provider);
    Demo.toast('Sandbox updated: ' + username + ' now has ' + Demo.PROVIDER_NAMES[provider]);
    viewEnroll({
      success: provider === 'kbv' ? t('msg.kbv_saved') : t('msg.enrolled', { Provider: T('provider.' + provider + '.name') }),
    });
  }
  function cancelLink() {
    return '<a href="#enroll" class="btn-link" style="display: block; text-align: center; margin-top: 1rem;">' + t('common.cancel') + '</a>';
  }

  function newSecret() {
    var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', out = '';
    var rnd = new Uint8Array(32);
    crypto.getRandomValues(rnd);
    for (var i = 0; i < rnd.length; i++) out += alphabet[rnd[i] % 32];
    return out;
  }

  // A QR-shaped pattern derived from the secret. It carries no data: the
  // product shows a real, scannable code here.
  function placeholderQr(seed) {
    var n = 29, cell = 6, pad = 13, size = n * cell + pad * 2, rects = '';
    var h = 2166136261;
    function next() {
      h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
      return (h >>> 0) / 4294967296;
    }
    for (var i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
    function inFinder(r, c) { return (r < 8 && c < 8) || (r < 8 && c >= n - 8) || (r >= n - 8 && c < 8); }
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (inFinder(r, c)) continue;
        if (next() < 0.48) rects += '<rect x="' + (pad + c * cell) + '" y="' + (pad + r * cell) + '" width="' + cell + '" height="' + cell + '"/>';
      }
    }
    [[0, 0], [0, n - 7], [n - 7, 0]].forEach(function (p) {
      var x = pad + p[1] * cell, y = pad + p[0] * cell;
      rects += '<path fill-rule="evenodd" d="M' + x + ' ' + y + 'h' + 7 * cell + 'v' + 7 * cell + 'h-' + 7 * cell + 'zM' +
        (x + cell) + ' ' + (y + cell) + 'v' + 5 * cell + 'h' + 5 * cell + 'v-' + 5 * cell + 'z"/>' +
        '<rect x="' + (x + 2 * cell) + '" y="' + (y + 2 * cell) + '" width="' + 3 * cell + '" height="' + 3 * cell + '"/>';
    });
    return '<svg class="demo-qr" viewBox="0 0 ' + size + ' ' + size + '" role="img" aria-label="Placeholder for the authenticator QR code" fill="#0f172a">' + rects + '</svg>';
  }

  function viewEnrollTotp(username, secret, error) {
    var u = Demo.getUser(state, username);
    show('enroll',
      '<h3>' + t('totp.heading') + '</h3>' +
      alertBox('error', error) +
      '<div class="totp-setup">' +
        '<p>' + t('totp.scan') + '</p>' +
        '<div class="qr-container">' + placeholderQr(secret) + '</div>' +
        '<details class="manual-entry"><summary>' + t('totp.manual') + '</summary>' +
          '<div class="secret-display"><code>' + esc(secret) + '</code></div></details>' +
        '<form id="f">' +
          '<div class="form-group">' +
            '<label for="code">' + t('common.verification_code') + '</label>' +
            '<input type="text" id="code" name="code" placeholder="' + t('totp.code_ph') + '" autofocus autocomplete="one-time-code" inputmode="numeric" maxlength="6">' +
            '<p class="form-help">' + t('totp.code_help') + '</p>' +
          '</div>' +
          '<button type="submit" class="btn btn-primary btn-full">' + t('totp.verify_complete') + '</button>' +
        '</form>' +
        cancelLink() +
      '</div>' +
      hint('The QR code is a placeholder pattern with nothing to scan; the product shows a real one. ' +
        'To finish, enter <code class="demo-code">' + codeFor(u) + '</code>.'),
      function () { viewEnrollTotp(username, secret, error); });
    onSubmit('f', function () {
      if ($('code').value.trim() !== codeFor(u)) return viewEnrollTotp(username, secret, t('err.invalid_code'));
      finishEnroll(username, 'totp');
    });
  }

  function viewEnrollWebauthn(username) {
    show('enroll',
      '<h3>' + t('wa.heading') + '</h3>' +
      '<p>' + t('wa.help') + '</p>' +
      '<form id="f" style="margin-top: 1rem;">' +
        '<button type="submit" id="wa-register" class="btn btn-primary btn-full">' + t('wa.register') + '</button>' +
      '</form>' +
      cancelLink() +
      hint('No real key is registered: the browser’s security-key prompt is simulated.'),
      function () { viewEnrollWebauthn(username); });
    onSubmit('f', function () {
      var btn = $('wa-register');
      btn.disabled = true;
      btn.textContent = T('wa.waiting');
      setTimeout(function () {
        // Still on this page? (The visitor may have navigated away meanwhile.)
        if ($('wa-register') === btn) finishEnroll(username, 'webauthn');
      }, 900);
    });
  }

  function viewEnrollKbv(username, error, values) {
    values = values || [];
    var slots = [];
    for (var i = 0; i < Demo.KBV_REQUIRED; i++) slots.push(i);
    show('enroll',
      '<h3>' + t('kbv.setup_heading') + '</h3>' +
      alertBox('error', error) +
      '<p class="verify-prompt">' + t('kbv.setup_prompt', { Username: username }) + '</p>' +
      '<p class="form-help">' + t('kbv.setup_help', { Required: Demo.KBV_REQUIRED, MinLen: Demo.KBV_MIN_ANSWER }) + '</p>' +
      '<form id="f" style="margin-top: 1rem;">' +
      slots.map(function (i) {
        var v = values[i] || {};
        return '<div class="form-group">' +
          '<label for="question_' + i + '">' + t('kbv.question_n', { Number: i + 1 }) + '</label>' +
          '<select id="question_' + i + '" name="question_' + i + '">' +
            '<option value="">' + t('kbv.select_placeholder') + '</option>' +
            Demo.KBV_QUESTIONS.map(function (q, qi) {
              return '<option value="' + qi + '"' + (String(qi) === v.q ? ' selected' : '') + '>' + esc(q) + '</option>';
            }).join('') +
          '</select>' +
          '<input type="text" id="answer_' + i + '" name="answer_' + i + '" placeholder="' + t('kbv.answer_ph') + '" value="' + esc(v.a || '') + '" autocomplete="off" style="margin-top: 0.5rem;">' +
        '</div>';
      }).join('') +
        '<button type="submit" class="btn btn-primary btn-full">' + t('kbv.save') + '</button>' +
      '</form>' +
      cancelLink() +
      hint('The questions are the product’s defaults; an administrator can change them. Answers typed here are not stored.'),
      function () { viewEnrollKbv(username, error, values); });
    onSubmit('f', function () {
      var vals = slots.map(function (i) {
        return { q: $('question_' + i).value, a: $('answer_' + i).value.trim() };
      });
      var fail = function (key) { viewEnrollKbv(username, t(key), vals); };
      if (vals.some(function (v) { return v.q === ''; })) return fail('err.kbv_choose_all');
      var qs = vals.map(function (v) { return v.q; }), as = vals.map(function (v) { return v.a.toLowerCase(); });
      if (new Set(qs).size !== qs.length) return fail('err.kbv_dup_question');
      if (as.some(function (a) { return a.length < Demo.KBV_MIN_ANSWER; })) return fail('err.kbv_answer_short');
      if (new Set(as).size !== as.length) return fail('err.kbv_dup_answer');
      finishEnroll(username, 'kbv');
    });
  }

  // ---- Routing: the nav links and tiles are plain #links ---------------------
  function route() {
    state = Demo.load(); // re-read in case another tab changed it
    switch (location.hash.replace('#', '')) {
      case 'reset':  return viewIdentify();
      case 'change': return viewChange();
      case 'unlock': return viewUnlock();
      case 'enroll': return viewEnroll();
      default:       return viewHome();
    }
  }
  window.addEventListener('hashchange', route);
  // A link to the page already showing doesn't fire hashchange; restart the flow anyway.
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href^="#"]');
    if (a && a.getAttribute('href') === (location.hash || '#home') && a.id !== 'enroll-link') route();
  });

  // ---- Start ---------------------------------------------------------------
  var saved = 'en';
  try { saved = localStorage.getItem(LANG_KEY) || 'en'; } catch (e) {}
  if (!LOCALES.some(function (l) { return l[0] === saved; })) saved = 'en';

  loadLocale('en')
    .then(function (data) {
      english = data;
      strings = data;
      route();
      if (saved !== 'en') return setLanguage(saved);
    })
    .catch(function () {
      viewEl.innerHTML = '<div class="alert alert-error">The demo could not load its text. Reload the page to try again.</div>';
    });
})();
