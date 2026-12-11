// Admin Console demo.
//
// Renders the product's console (templates/admin/*.html) with its own markup
// and class names: the sign-in card, then the sidebar layout with three working
// pages (Dashboard, Rules, Activity log). The other sidebar pages show the
// product's page header and say they are not part of the online demo.
//
// The activity log and the dashboard's "Recent changes" are built from the
// shared sandbox, so a reset done in the Self-Service Portal demo or an action
// taken in the Helpdesk demo is listed here.
//
// Anything inside a .demo-hint box is the demo talking, not the product.
(function () {
  'use strict';

  var SESSION_FLAG = 'adps_demo_admin_in';
  var esc = Demo.esc;
  var app = document.getElementById('app');
  var creds = Demo.CREDS.admin;
  var state = Demo.load();

  function isSignedIn() {
    try { return sessionStorage.getItem(SESSION_FLAG) === '1'; } catch (e) { return false; }
  }
  function setSignedIn(v) {
    try { v ? sessionStorage.setItem(SESSION_FLAG, '1') : sessionStorage.removeItem(SESSION_FLAG); } catch (e) {}
  }
  function hint(html, cls) { return '<div class="demo-hint' + (cls ? ' ' + cls : '') + '">' + html + '</div>'; }
  function $(id) { return document.getElementById(id); }

  // ---- Sign-in (login.html) --------------------------------------------------
  function renderLogin() {
    app.innerHTML =
      '<div class="login-container"><div class="login-card">' +
        '<img class="login-logo" src="/brand/adpasssync-mark-on-light.svg" alt="ADPassSync" width="56" height="56">' +
        '<h1>ADPassSync</h1>' +
        '<h2>Admin Console</h2>' +
        '<form id="login">' +
          '<div class="form-group">' +
            '<label for="username">Username</label>' +
            '<input type="text" id="username" name="username" placeholder="username or DOMAIN\\username" value="' + esc(creds.user) + '" autocomplete="off">' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="password">Password</label>' +
            '<input type="password" id="password" name="password" value="' + esc(creds.pass) + '" autocomplete="off">' +
          '</div>' +
          '<button type="submit" class="btn btn-primary btn-full">Sign In</button>' +
        '</form>' +
        '<p class="login-help">Sign in with your Active Directory credentials. ' +
          'Access requires membership in the ADPassSync Admins group.</p>' +
        hint('The sign-in is filled in for you and nothing is checked: just press <strong>Sign In</strong>.') +
      '</div></div>';
    $('login').addEventListener('submit', function (e) {
      e.preventDefault();
      setSignedIn(true);
      state = Demo.load();
      Demo.logSignIn(state, 'admin');
      route();
    });
  }

  // ---- Console layout (layout.html) -----------------------------------------
  var NAV = [
    ['dashboard', 'Dashboard'],
    [null, 'Password policy'],
    ['rules', 'Rules'],
    ['exceptions', 'Group exceptions'],
    ['messages', 'User messages'],
    ['breached', 'Breached-password list'],
    [null, 'Portals'],
    ['portal', 'Self-service portal'],
    ['helpdesk', 'Helpdesk portal'],
    [null, 'Monitoring'],
    ['audit', 'Activity log'],
    ['audit-report', 'Password audit'],
    ['siem', 'SIEM export'],
    [null, 'System'],
    ['sync-targets', 'Password sync targets'],
    ['administration', 'Administration'],
    ['license', 'License'],
  ];

  function renderLayout(page, content) {
    app.innerHTML =
      '<div class="layout">' +
        '<nav class="sidebar" aria-label="Admin console">' +
          '<div class="sidebar-header"><div class="sidebar-brand">' +
            '<img class="sidebar-logo" src="/brand/adpasssync-mark.svg" alt="ADPassSync" width="28" height="28">' +
            '<div><h2>ADPassSync</h2><span class="badge">Admin</span></div>' +
          '</div></div>' +
          '<ul class="nav-links">' +
          NAV.map(function (n) {
            if (!n[0]) return '<li class="nav-group">' + n[1] + '</li>';
            return '<li><a href="#' + n[0] + '"' + (n[0] === page ? ' aria-current="page"' : '') + '>' + n[1] + '</a></li>';
          }).join('') +
          '</ul>' +
          '<div class="sidebar-footer">' +
            '<span class="username">' + esc(creds.user) + '</span>' +
            '<button type="button" class="btn-link" id="logout">Logout</button>' +
          '</div>' +
        '</nav>' +
        '<div class="content-scroll"><main class="content">' + content + '</main></div>' +
      '</div>';
    $('logout').addEventListener('click', function () { setSignedIn(false); route(); });
    var current = app.querySelector('.nav-links a[aria-current="page"]');
    if (current && current.scrollIntoView) current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function pageHead(eyebrow, title, intro) {
    return '<header class="page-head"><div>' +
      (eyebrow ? '<div class="page-eyebrow">' + eyebrow + '</div>' : '') +
      '<h1>' + title + '</h1>' +
      '<p class="page-intro">' + intro + '</p>' +
      '</div></header>';
  }
  function summaryHtml(policy) {
    return '<p class="summary-text">' + Demo.policySummary(policy).map(function (p) {
      return p.bold ? '<b>' + esc(p.text) + '</b>' : esc(p.text);
    }).join('') + '</p>';
  }

  // ---- Dashboard (dashboard.html) --------------------------------------------
  // The log actions that count as console changes, and how the dashboard words them.
  var CHANGE_WORDS = {
    config_policy_update: 'published the password rules',
    settings_update: 'changed settings',
  };

  function renderDashboard() {
    var c = Demo.COMPONENTS;
    var up = Demo.formatDuration(Demo.now() - state.startedAt);
    var agentUp = Demo.formatDuration(Demo.now() - state.startedAt - 60000);
    var changes = state.events.filter(function (e) { return CHANGE_WORDS[e.action]; }).slice(0, 5);

    renderLayout('dashboard',
      '<header class="page-head"><div>' +
        '<h1>Dashboard</h1>' +
        '<p class="page-intro">What needs your attention, how the components are doing and the password rules in plain words.</p>' +
      '</div></header>' +

      '<section class="panel" aria-labelledby="attention-h">' +
        '<h2 id="attention-h">Needs attention</h2>' +
        '<div style="margin-top: 0.4rem;">' +
          '<div class="attention-item">' +
            '<span class="attention-dot warn" aria-hidden="true"></span>' +
            '<div class="attention-text">' +
              '<strong>The breached-password check is on, but this service has no list loaded</strong>' +
              '<div>The portals can\'t warn users about breached passwords; domain controllers still check their own copies.</div>' +
            '</div>' +
            '<a class="btn btn-secondary btn-sm" href="#breached">Breached-password list</a>' +
          '</div>' +
        '</div>' +
      '</section>' +

      '<div class="health-cards">' +
        '<section class="health-card" aria-labelledby="svc-h">' +
          '<div class="panel-head"><h2 id="svc-h">This service</h2><span class="chip chip-ok">Running</span></div>' +
          '<div class="health-lines">Version ' + c.version + '<br>Built ' + c.built + '<br>Up ' + up + '</div>' +
        '</section>' +
        '<section class="health-card" aria-labelledby="relay-h">' +
          '<div class="panel-head"><h2 id="relay-h">Relay</h2><span class="chip chip-ok">Connected</span></div>' +
          '<div class="health-lines">' + c.relayHost + '<br>Version ' + c.version + '<br>Connected for ' + up + '</div>' +
        '</section>' +
        '<section class="health-card" aria-labelledby="agents-h">' +
          '<div class="panel-head"><h2 id="agents-h">Domain controller agents</h2>' +
            '<span class="chip chip-ok">' + c.agents.length + ' connected</span></div>' +
          '<table><tbody>' +
          c.agents.map(function (a) {
            return '<tr><td>' + a + '</td><td>' + c.version + '</td><td>' + agentUp + '</td></tr>';
          }).join('') +
          '</tbody></table>' +
        '</section>' +
      '</div>' +

      '<div class="split">' +
        '<section class="panel split-main" aria-labelledby="rules-h">' +
          '<div class="panel-head"><h2 id="rules-h">Password rules</h2>' +
            '<span class="chip chip-ok">Version ' + state.policy.version + '</span></div>' +
          summaryHtml() +
          '<p class="panel-foot">Published by ' + esc(state.policy.updatedBy) + ', ' + Demo.displayTime(state.policy.updatedAt) + '.</p>' +
          '<div class="page-actions" style="margin-top: 0.9rem;">' +
            '<a href="#rules" class="btn btn-primary">Edit rules</a>' +
            '<a href="#exceptions" class="btn btn-secondary">Group exceptions</a>' +
          '</div>' +
        '</section>' +
        '<section class="panel split-aside" aria-labelledby="changes-h">' +
          '<h2 id="changes-h">Recent changes</h2>' +
          '<div style="margin-top: 0.4rem;">' +
          changes.map(function (e) {
            return '<div class="change-row">' +
              '<span class="change-when">' + Demo.displayTime(e.ts) + '</span>' +
              '<span class="change-what"><strong>' + esc(e.username) + '</strong> ' +
                esc(CHANGE_WORDS[e.action] + (e.details ? ' (' + e.details + ')' : '')) + '</span>' +
            '</div>';
          }).join('') +
          '</div>' +
          '<p class="panel-foot"><a href="#audit">Activity log</a></p>' +
        '</section>' +
      '</div>' +

      hint('The components above are a made-up lab: one service, one relay and three domain controllers. ' +
        'The attention item is real for this demo, though: no breached-password list is loaded here. ' +
        'What you do in the <a href="reset.html">Self-Service Portal</a> and <a href="helpdesk.html">Helpdesk</a> ' +
        'demos shows up in the <a href="#audit">Activity log</a>.'));
  }

  // ---- Rules (policy_page.html, policy_form.html) ---------------------------
  var TEMPLATE_CARDS = [
    ['recommended', 'Recommended', '15+ characters, every blocklist, no character-type rules. Follows NIST SP 800-63B.'],
    ['windows', 'Windows-style complexity', '8+ characters, 3 of the 4 types, not the username. Like AD\'s complexity setting.'],
    ['high', 'High security', '16+ characters, 3 of the 4 types, 5 different characters, every blocklist.'],
  ];
  var LANGUAGES = [
    ['en', 'English'], ['de', 'Deutsch'], ['es', 'Español'], ['fr', 'Français'], ['it', 'Italiano'],
    ['ja', '日本語'], ['tr', 'Türkçe'], ['zh-Hans', '简体中文'], ['zh-Hant', '繁體中文'],
  ];
  var locales = {};          // code -> messages, loaded on demand
  var previewTemplate = '';  // '' = the published rules
  var previewLang = 'en';

  function loadLocale(code) {
    if (locales[code]) return Promise.resolve(locales[code]);
    return fetch('locales/' + code + '.json')
      .then(function (r) {
        if (!r.ok) throw new Error('status ' + r.status);
        return r.json();
      })
      .then(function (data) { locales[code] = data; return data; });
  }

  function renderRules() {
    renderLayout('rules',
      pageHead('Password policy', 'Rules',
        'The rules every password must meet. Domain controllers enforce them on every change; the reset ' +
        'portal and the Windows sign-in screen check them while the user types.') +

      '<div class="chip-row" style="margin-bottom: 1rem;">' +
        '<span class="chip chip-ok">Live in Active Directory, version ' + state.policy.version + '</span>' +
        '<span class="chip">Published by ' + esc(state.policy.updatedBy) + ', ' + Demo.displayTime(state.policy.updatedAt) + '</span>' +
      '</div>' +

      '<div class="split">' +
      '<div class="split-main">' +
        '<section class="panel" aria-labelledby="sum-h">' +
          '<div class="panel-head"><h2 id="sum-h">In plain words</h2>' +
            '<span class="small muted">Updates as you edit</span></div>' +
          '<div id="policy-summary" aria-live="polite"></div>' +
          '<div class="templates">' +
            '<div class="small"><strong>Start from a template</strong> ' +
              '<span class="muted">(fills in the form; nothing changes until you publish)</span></div>' +
            '<div class="template-list">' +
            TEMPLATE_CARDS.map(function (tpl) {
              return '<button type="button" class="template-btn" data-template="' + tpl[0] + '" aria-pressed="false">' +
                '<strong>' + tpl[1] + '</strong><span>' + esc(tpl[2]) + '</span></button>';
            }).join('') +
              '<button type="button" class="template-btn" data-template="" aria-pressed="false">' +
                '<strong>Custom</strong><span>Your own combination of the rules below.</span></button>' +
            '</div>' +
          '</div>' +
        '</section>' +
        '<div id="rules-hint"></div>' +
      '</div>' +

      '<aside class="split-aside">' +
        '<section class="panel" aria-labelledby="see-h">' +
          '<div class="panel-head"><h2 id="see-h">What users see</h2>' +
            '<select id="preview_lang" aria-label="Preview language" style="width: auto;">' +
            LANGUAGES.map(function (l) {
              return '<option value="' + l[0] + '"' + (l[0] === previewLang ? ' selected' : '') + '>' + esc(l[1]) + '</option>';
            }).join('') +
            '</select></div>' +
          '<p class="panel-intro">The requirement list on the reset portal and the sign-in screen.</p>' +
          '<ul class="users-see" id="users-see"></ul>' +
          '<p class="panel-foot"><a href="#messages">Edit wording and languages</a></p>' +
        '</section>' +

        '<section class="panel" id="try" aria-labelledby="try-h">' +
          '<h2 id="try-h">Try a password</h2>' +
          '<p class="panel-intro">Checks the published rules, not unsaved changes.</p>' +
          '<div class="field-stack" style="margin-top: 0.75rem;">' +
            '<label for="try-username">Username</label>' +
            '<input type="text" id="try-username" autocomplete="off" spellcheck="false" placeholder="e.g. jsmith">' +
          '</div>' +
          '<div class="field-stack" style="margin-top: 0.6rem;">' +
            '<label for="try-password">Password</label>' +
            '<input type="text" id="try-password" autocomplete="off" spellcheck="false">' +
          '</div>' +
          '<div class="try-result" id="try-result" aria-live="polite" hidden></div>' +
          hint('Checked in your browser; nothing you type is sent anywhere. The dictionary rule uses a short sample word list here.') +
        '</section>' +

        '<section class="panel" aria-labelledby="exc-h">' +
          '<h2 id="exc-h">Group exceptions</h2>' +
          '<p class="panel-intro">None. Every user gets the rules on this page.</p>' +
          '<p class="panel-foot"><a href="#exceptions">View group exceptions</a></p>' +
        '</section>' +
      '</aside>' +
      '</div>');

    refreshPreview();
    [].forEach.call(app.querySelectorAll('[data-template]'), function (b) {
      b.addEventListener('click', function () {
        previewTemplate = b.getAttribute('data-template');
        refreshPreview();
      });
    });
    $('preview_lang').addEventListener('change', function () {
      previewLang = this.value;
      refreshPreview();
    });
    $('try-username').addEventListener('input', runTry);
    $('try-password').addEventListener('input', runTry);
  }

  // Redraws the summary, the template marks and "What users see" for the
  // template being previewed (or the published rules).
  function refreshPreview() {
    var policy = previewTemplate ? Demo.templatePolicy(previewTemplate) : Demo.POLICY;
    $('policy-summary').innerHTML = summaryHtml(policy);
    [].forEach.call(app.querySelectorAll('[data-template]'), function (b) {
      var on = b.getAttribute('data-template') === previewTemplate;
      b.classList.toggle('is-current', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var name = (TEMPLATE_CARDS.filter(function (t) { return t[0] === previewTemplate; })[0] || [])[1];
    $('rules-hint').innerHTML = hint(
      (name
        ? 'Previewing the <strong>' + name + '</strong> template: the summary and “What users see” show what it would publish. '
        : 'These are the published rules (“Custom”). Pick a template to preview what it would publish. ') +
      'In the product the rule-by-rule editor follows here (length, character types, blocklists, expiry, long passphrases) ' +
      'with a review step before publishing. The online demo has neither, so the published rules never change.',
      'above');

    var reqs = Demo.requirements(policy);
    var lang = previewLang;
    loadLocale(lang).then(function (messages) {
      var list = $('users-see');
      if (!list || lang !== previewLang) return;
      list.innerHTML = reqs.map(function (r) {
        var text = (messages[r.key] || r.key).replace(/\{\{\.N\}\}/g, r.n);
        return '<li>' + esc(text) + '</li>';
      }).join('');
    }).catch(function () {
      var list = $('users-see');
      if (list) list.innerHTML = '<li>The requirement text could not be loaded. Reload the page.</li>';
    });
  }

  // The tester, with the product's wording for the result.
  function runTry() {
    var pw = $('try-password').value, out = $('try-result');
    if (!pw) { out.hidden = true; out.textContent = ''; return; }
    var res = Demo.checkPassword(pw, $('try-username').value);
    var n = res.violations.length;
    out.className = 'try-result ' + (res.allowed ? 'try-pass' : 'try-fail');
    out.innerHTML =
      '<div style="font-weight:600;">' +
        (res.allowed ? 'Accepted: meets every rule checked' : 'Refused: ' + n + (n === 1 ? ' rule fails' : ' rules fail')) +
      '</div>' +
      (n ? '<ul>' + res.violations.map(function (v) { return '<li>' + esc(v.message) + '</li>'; }).join('') + '</ul>' : '') +
      (res.skipped.length
        ? '<div class="try-note">Not checked: ' + esc(res.skipped.map(function (s) { return s.reason; }).join('; ')) + '</div>'
        : '');
    out.hidden = false;
  }

  // ---- Activity log (audit.html) --------------------------------------------
  function renderAudit() {
    renderLayout('audit',
      pageHead('Monitoring', 'Activity log', 'What administrators, helpdesk staff and users did, newest first.') +
      hint('This log is the sandbox’s: resets, unlocks and enrollments from the ' +
        '<a href="reset.html">Self-Service Portal</a> and <a href="helpdesk.html">Helpdesk</a> demos are added at the top. ' +
        'The older entries and all addresses are made up.', 'above') +
      '<div class="table-scroll"><table class="data-table">' +
        '<thead><tr><th>Timestamp</th><th>Action</th><th>Username</th><th>Source IP</th><th>Status</th><th>Details</th></tr></thead>' +
        '<tbody>' +
        state.events.map(function (e) {
          return '<tr>' +
            '<td>' + Demo.logTime(e.ts) + '</td>' +
            '<td><code>' + esc(e.action) + '</code></td>' +
            '<td>' + esc(e.username) + '</td>' +
            '<td>' + esc(e.ip || '') + '</td>' +
            '<td>' + (e.success ? '<span class="status-ok">OK</span>' : '<span class="status-warn">FAIL</span>') + '</td>' +
            '<td>' + esc(e.details || '') + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div>' +
      '<div class="pagination"><span>Page 1</span></div>');
  }

  // ---- Pages the demo doesn't include ---------------------------------------
  // Eyebrow, title and intro are the product's page headers.
  var OTHER_PAGES = {
    exceptions: ['Password policy', 'Group exceptions',
      'Stricter rules for chosen groups, OUs or users, such as longer passwords for administrators.'],
    messages: ['Password policy', 'User messages',
      'How each rule is described to users on the reset portal and on the sign-in screen, per language. The text also ' +
      'replaces the reason given when a password fails that rule. Leave a box empty to keep the built-in text shown in ' +
      'grey; <code>{n}</code> stands for the rule\'s number.'],
    breached: ['Password policy', 'Breached-password list',
      'Passwords seen in public data breaches. When the <a href="#rules">Breached passwords</a> rule is on, they are ' +
      'refused. Each domain controller checks its own copy of the list, so no password leaves your network for this check.'],
    portal: ['Portals', 'Self-service portal',
      'Where users reset a forgotten password, change it or unlock their account, at <code>/reset/</code>. ' +
      'The password rules it checks are on the <a href="#rules">Rules</a> page.'],
    helpdesk: ['Portals', 'Helpdesk portal',
      'Configure the helpdesk portal at <code>/resethelp</code> and decide which AD principals can reset which users\' passwords.'],
    'audit-report': ['Monitoring', 'Password audit',
      'A scheduled sweep of the passwords already in Active Directory: breached, weak, shared and empty passwords and ' +
      'other credential risks. Findings never carry a password or hash.'],
    siem: ['Monitoring', 'SIEM export',
      'Where the service sends its security events for your SIEM: syslog, HTTPS (Splunk HEC, Microsoft Sentinel or a ' +
      'generic collector) or a JSON lines file. These are the events the activity log shows.'],
    'sync-targets': ['System', 'Password sync targets',
      'Other directories that get a copy of each password change, such as OpenLDAP. After Active Directory saves a ' +
      'change, this service writes the new password to each target below in the format set for that target, usually ' +
      'a salted hash. The service itself keeps no password or hash.'],
    administration: ['System', 'Administration',
      'Who can sign in to this console, how long web sessions last and how much the service logs.'],
    license: ['System', 'License',
      'Upload a license file to activate or renew ADPassSync. It is checked on this server, saved in its database and ' +
      'published to Active Directory, where the relay and the domain controllers read it.'],
  };
  var OTHER_LINKS = {
    portal: ' You can use the portal itself in the <a href="reset.html">Self-Service Portal demo</a>.',
    helpdesk: ' You can use the portal itself in the <a href="helpdesk.html">Helpdesk demo</a>.',
  };

  function renderOther(page) {
    var p = OTHER_PAGES[page];
    renderLayout(page,
      pageHead(p[0], p[1], p[2]) +
      hint('The settings on this page are not part of the online demo. The <a href="#dashboard">Dashboard</a>, ' +
        '<a href="#rules">Rules</a> and <a href="#audit">Activity log</a> are.' + (OTHER_LINKS[page] || ''), 'above'));
  }

  // ---- Routing ---------------------------------------------------------------
  function route() {
    if (!isSignedIn()) return renderLogin();
    state = Demo.load(); // re-read: the other demos may have changed it
    var page = location.hash.replace('#', '') || 'dashboard';
    if (page === 'rules') renderRules();
    else if (page === 'audit') renderAudit();
    else if (OTHER_PAGES[page]) renderOther(page);
    else renderDashboard();
  }
  window.addEventListener('hashchange', route);
  // Another tab (the portal or helpdesk demo) changed the sandbox: refresh the log.
  window.addEventListener('storage', function () {
    if (isSignedIn() && location.hash === '#audit') route();
  });

  route();
})();
