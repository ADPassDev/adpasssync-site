// Demo landing page: suggested-scenario text, credential display, and the
// sandbox reset link. External rather than inline because the CSP in
// public/_headers sets script-src 'self', which blocks inline <script>.
// Depends on Demo from demo-state.js, which must load first.

(function () {
  'use strict';
  var esc = Demo.esc;
  var state = Demo.load();
  var sug = Demo.getUser(state, Demo.SUGGESTED);
  var txt = document.getElementById('suggest-text');
  if (sug) {
    txt.innerHTML =
      'open the <strong>Self-Service Portal</strong> and reset the password of <strong>' + esc(sug.name) +
      '</strong> (username <code>' + esc(sug.username) + '</code>), whose account is ' +
      (sug.locked ? 'currently <strong>locked</strong>' : 'in the sandbox') + '. ' +
      'Then open the <strong>Admin Console</strong> and find the reset in its activity log.';
  }
  document.getElementById('cred-admin').textContent = Demo.CREDS.admin.user + '  /  ' + Demo.CREDS.admin.pass;
  document.getElementById('cred-help').textContent = Demo.CREDS.helpdesk.user + '  /  ' + Demo.CREDS.helpdesk.pass;

  document.getElementById('reset-sandbox').addEventListener('click', function (e) {
    e.preventDefault();
    Demo.reset();
    location.reload();
  });
})();
