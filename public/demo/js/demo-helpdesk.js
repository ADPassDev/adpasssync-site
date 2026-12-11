// Helpdesk portal demo.
//
// Renders the product's helpdesk portal (templates/helpdesk/*.html) with its
// own markup, class names and wording: the sign-in card, the user lookup with
// its per-row actions, the temporary-password result and the history page.
// Actions write to the shared sandbox and appear in the Admin Console demo's
// activity log.
//
// Anything inside a .demo-hint box is the demo talking, not the product.
(function () {
  'use strict';

  var SESSION_FLAG = 'adps_demo_help_in';
  var esc = Demo.esc;
  var app = document.getElementById('app');
  var creds = Demo.CREDS.helpdesk;
  var state = Demo.load();
  var query = '';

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
      '<div class="login-wrap"><div class="login-box">' +
        '<div class="login-brand">' +
          '<img src="/brand/adpasssync-mark.svg" alt="ADPassSync" width="48" height="48">' +
          '<h1>ADPassSync</h1>' +
          '<h2>Helpdesk Portal</h2>' +
        '</div>' +
        '<form id="login">' +
          '<div class="field">' +
            '<label class="con-label" for="username">Username</label>' +
            '<input type="text" class="con-input" id="username" name="username" placeholder="Enter your username" value="' + esc(creds.user) + '" autocomplete="off">' +
          '</div>' +
          '<div class="field">' +
            '<label class="con-label" for="password">Password</label>' +
            '<input type="password" class="con-input" id="password" name="password" value="' + esc(creds.pass) + '" autocomplete="off">' +
          '</div>' +
          '<button type="submit" class="btn-con primary" style="width:100%; padding:0.7rem;">Sign in</button>' +
        '</form>' +
        '<div class="login-note">Sign in with your AD credentials. You must be a member of the helpdesk group, ' +
          'and you can only act on users within your assigned scope.</div>' +
        hint('The sign-in is filled in for you and nothing is checked: just press <strong>Sign in</strong>.') +
      '</div></div>';
    $('login').addEventListener('submit', function (e) {
      e.preventDefault();
      setSignedIn(true);
      state = Demo.load();
      Demo.logSignIn(state, 'helpdesk');
      route();
    });
  }

  // ---- Portal layout (layout.html) ------------------------------------------
  function renderLayout(page, content) {
    app.innerHTML =
      '<header class="con-top">' +
        '<div class="con-brand">' +
          '<img src="/brand/adpasssync-mark.svg" alt="ADPassSync" width="28" height="28">' +
          '<span>ADPassSync</span>' +
          '<span class="badge">Helpdesk</span>' +
        '</div>' +
        '<div class="con-who">' +
          '<a href="#users"' + (page === 'users' ? ' aria-current="page"' : '') + '>Users</a>' +
          '<a href="#history"' + (page === 'history' ? ' aria-current="page"' : '') + '>History</a>' +
          '<span>' + esc(creds.user) + '</span>' +
          '<button type="button" class="btn-link" id="signout">Sign out</button>' +
        '</div>' +
      '</header>' +
      '<main class="con-main">' + content + '</main>';
    $('signout').addEventListener('click', function () { setSignedIn(false); route(); });
  }

  // ---- User lookup (dashboard.html, search_results.html) ---------------------
  function renderUsers(flashOK) {
    renderLayout('users',
      '<div class="con-h1">User lookup</div>' +
      '<p class="con-sub">Search a user, then reset their password, unlock their account, or force MFA re-enrollment ' +
        'on their behalf. You can only act on users within your assigned scope.</p>' +
      '<div class="con-search">' +
        '<label class="con-label" for="query">Search users</label>' +
        '<input type="text" class="con-input" id="query" name="query" placeholder="Search name, username or email…" autocomplete="off" value="' + esc(query) + '">' +
      '</div>' +
      '<div class="panel"><div id="user-list"></div></div>' +
      hint('Every action here changes only the sandbox. Each one is confirmed with a browser prompt, as in the product, ' +
        'and is then listed in the <a href="admin.html#audit">Admin Console’s activity log</a>.'));
    renderUserList(flashOK);
    $('query').addEventListener('input', function () {
      query = this.value;
      renderUserList();
    });
  }

  function renderUserList(flashOK) {
    var list = $('user-list');
    var users = Demo.findUsers(state, query);
    var matching = query.trim() ? ' matching "' + esc(query.trim()) + '"' : '';
    if (!users.length) {
      list.innerHTML = '<p class="empty">No users found' + matching + '. Check your scope assignments in the Admin Console.</p>';
      return;
    }
    list.innerHTML =
      (flashOK ? '<div class="con-msg ok">' + esc(flashOK) + '</div>' : '') +
      '<table class="con-table">' +
        '<thead><tr><th>User</th><th>Status</th><th>MFA</th><th>Actions</th></tr></thead>' +
        '<tbody>' + users.map(rowFor).join('') + '</tbody>' +
      '</table>' +
      '<p class="con-sub" style="margin: 1rem 0 0; font-size: 0.8rem;">' + users.length + ' user(s) in your scope' + matching + '.</p>';
    [].forEach.call(list.querySelectorAll('[data-act]'), function (btn) {
      btn.addEventListener('click', function () {
        doAction(btn.getAttribute('data-act'), btn.getAttribute('data-user'));
      });
    });
  }

  function rowFor(u) {
    var name = esc(u.username);
    return '<tr>' +
      '<td><div class="who-cell"><span class="av">' + esc(u.initials) + '</span>' +
        '<span>' + esc(u.name) + '<small>' + esc(u.email) + '</small></span></div></td>' +
      '<td>' + (u.locked ? '<span class="pill red">Locked</span>' : '<span class="pill green">Active</span>') + '</td>' +
      '<td>' + (u.factors.length ? '<span class="pill blue">Enrolled</span>' : '<span class="pill muted">None</span>') + '</td>' +
      '<td><div class="con-actions">' +
        '<button class="btn-con primary" type="button" data-act="reset" data-user="' + name + '">Reset password</button>' +
        '<button class="btn-con" type="button" data-act="unlock" data-user="' + name + '"' + (u.locked ? '' : ' disabled') + '>Unlock</button>' +
        '<button class="btn-con" type="button" data-act="mfa" data-user="' + name + '"' + (u.factors.length ? '' : ' disabled') + '>Force MFA</button>' +
      '</div></td></tr>';
  }

  // The confirmation texts and result messages are the product's.
  function doAction(act, username) {
    state = Demo.load();
    var u = Demo.getUser(state, username);
    if (!u) return;
    if (act === 'reset') {
      if (!confirm('Reset the password for ' + username + '? A temporary password will be generated and they must change it at next sign-in.')) return;
      Demo.resetPassword(state, username, { by: creds.user });
      renderResetResult(username, Demo.tempPassword());
    } else if (act === 'unlock') {
      if (!confirm('Unlock ' + username + '?')) return;
      Demo.unlockAccount(state, username, { by: creds.user });
      renderUserList(username + ' unlocked.');
    } else if (act === 'mfa') {
      if (!confirm('Clear enrolled MFA factors for ' + username + '? They will have to re-enroll at next sign-in.')) return;
      Demo.clearFactors(state, username, creds.user);
      renderUserList(username + ' must re-enroll MFA at next sign-in.');
    }
  }

  // The temporary password, shown once (reset_result.html).
  function renderResetResult(username, temp) {
    var list = $('user-list');
    list.innerHTML =
      '<div class="con-msg ok">1 user(s) processed by ' + esc(creds.user) + '. Communicate temporary passwords securely — they are shown only once.</div>' +
      '<table class="con-table">' +
        '<thead><tr><th>User</th><th>Temporary password</th><th>Status</th></tr></thead>' +
        '<tbody><tr>' +
          '<td><strong>' + esc(username) + '</strong></td>' +
          '<td><code class="temp-password">' + esc(temp) + '</code>' +
            '<button type="button" class="copy-btn" id="copy">Copy</button></td>' +
          '<td><span class="status-indicator status-ok">Reset</span></td>' +
        '</tr></tbody>' +
      '</table>' +
      '<p class="con-sub" style="margin: 1rem 0; font-size: 0.8rem;">All reset users must change their password at next sign-in.</p>' +
      '<button class="btn-con primary" type="button" id="back">&larr; Back to users</button>';
    $('back').addEventListener('click', function () { renderUserList(); });
    $('copy').addEventListener('click', function () {
      var btn = this;
      var done = function () {
        btn.textContent = 'Copied!';
        setTimeout(function () { btn.textContent = 'Copy'; }, 2000);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(temp).then(done, function () {});
    });
  }

  // ---- History (history.html): this operator's own resets -----------------
  function renderHistory() {
    var entries = state.events.filter(function (e) {
      return e.action === 'helpdesk_password_reset' && e.details.indexOf('reset by ' + creds.user) === 0;
    });
    renderLayout('history',
      '<div class="con-h1">Helpdesk history</div>' +
      '<p class="con-sub">Recent password resets performed through the helpdesk portal.</p>' +
      '<div class="panel">' +
      (entries.length
        ? '<table class="con-table">' +
            '<thead><tr><th>User</th><th>Time</th><th>Source IP</th><th>Details</th></tr></thead>' +
            '<tbody>' + entries.map(function (e) {
              return '<tr><td><strong>' + esc(e.username) + '</strong></td><td>' + Demo.logTime(e.ts) + '</td><td>' +
                esc(e.ip || '') + '</td><td>' + esc(e.details) + '</td></tr>';
            }).join('') + '</tbody></table>'
        : '<p class="empty">No helpdesk password resets have been performed yet.</p>') +
      '</div>');
  }

  // ---- Routing ---------------------------------------------------------------
  function route() {
    if (!isSignedIn()) return renderLogin();
    state = Demo.load(); // re-read: the other demos may have changed it
    if (location.hash === '#history') renderHistory();
    else renderUsers();
  }
  window.addEventListener('hashchange', route);

  route();
})();
