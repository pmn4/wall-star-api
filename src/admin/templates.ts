/** Dark Wall⍟Star admin UI — matches iOS palette (#09060E / #E82A8C). ~Nas (probably): "One mic, one theme, one dashboard." */

const HEAD_ICONS = `
  <link rel="icon" href="/admin/favicon.ico" sizes="any" />
  <link rel="apple-touch-icon" href="/admin/apple-touch-icon.png" />`;

const SHARED_STYLES = `
  :root {
    --bg: #09060E;
    --surface: #120d1a;
    --border: #2a2038;
    --text: #f4eef8;
    --muted: #9b8fad;
    --accent: #E82A8C;
    --accent-dim: #a81d64;
    --ok: #3dd68c;
    --warn: #f5c542;
    --err: #ff5c7a;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100%; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    background: radial-gradient(ellipse 120% 80% at 50% -20%, #1a0f28 0%, var(--bg) 55%);
    color: var(--text);
    line-height: 1.45;
  }
  .stars {
    position: fixed; inset: 0; pointer-events: none; opacity: 0.35;
    background-image:
      radial-gradient(1px 1px at 10% 20%, #fff8, transparent),
      radial-gradient(1px 1px at 80% 40%, #fff6, transparent),
      radial-gradient(1.5px 1.5px at 40% 70%, #E82A8C44, transparent),
      radial-gradient(1px 1px at 65% 15%, #fff5, transparent);
  }
  .wrap { position: relative; max-width: 1080px; margin: 0 auto; padding: 2rem 1.25rem 3rem; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 2rem; flex-wrap: wrap; }
  .logo { display: flex; align-items: center; gap: 0.65rem; font-weight: 700; font-size: 1.25rem; letter-spacing: 0.02em; }
  .logo span.accent { color: var(--accent); }
  .badge { font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.12em; color: var(--muted); border: 1px solid var(--border); padding: 0.2rem 0.5rem; border-radius: 999px; }
  h1 { margin: 0 0 0.25rem; font-size: 1.75rem; }
  .sub { color: var(--muted); margin: 0 0 1.5rem; }
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 1.25rem 1.35rem;
    margin-bottom: 1rem;
  }
  .card h2 { margin: 0 0 0.75rem; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
  .grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); }
  .stat { font-size: 1.75rem; font-weight: 700; color: var(--accent); }
  .stat-label { font-size: 0.85rem; color: var(--muted); }
  .pill { display: inline-block; padding: 0.15rem 0.55rem; border-radius: 6px; font-size: 0.8rem; font-weight: 600; }
  .pill.ok { background: #3dd68c22; color: var(--ok); }
  .pill.bad { background: #ff5c7a22; color: var(--err); }
  .pill.warn { background: #f5c54222; color: var(--warn); }
  label { display: block; font-size: 0.85rem; color: var(--muted); margin-bottom: 0.35rem; }
  input[type="text"], input[type="password"] {
    width: 100%; padding: 0.65rem 0.75rem; border-radius: 8px;
    border: 1px solid var(--border); background: #0a0610; color: var(--text);
    font-size: 1rem;
  }
  input:focus { outline: 2px solid var(--accent-dim); border-color: var(--accent); }
  button, .btn {
    display: inline-block; cursor: pointer; border: none; border-radius: 8px;
    padding: 0.65rem 1.1rem; font-size: 0.95rem; font-weight: 600;
    background: linear-gradient(135deg, var(--accent), var(--accent-dim));
    color: #fff; text-decoration: none;
  }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-ghost { background: transparent; border: 1px solid var(--border); color: var(--muted); }
  .err-msg { color: var(--err); font-size: 0.9rem; margin-top: 0.75rem; }
  table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
  th, td { text-align: left; padding: 0.45rem 0.35rem; border-bottom: 1px solid var(--border); }
  th { color: var(--muted); font-weight: 500; }
  .login-box { max-width: 380px; margin: 4rem auto; }
  code { font-size: 0.8rem; color: var(--muted); word-break: break-all; }
`;

export function loginPage(error?: string): string {
  const errBlock = error ? `<p class="err-msg" role="alert">${escapeHtml(error)}</p>` : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Wall⍟Star Admin — Sign in</title>${HEAD_ICONS}
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <div class="stars" aria-hidden="true"></div>
  <div class="wrap login-box">
    <div class="logo" style="justify-content:center;margin-bottom:1.5rem">
      <span class="accent">✪</span> Wall<span class="accent">⍟</span>Star
    </div>
  <div class="card">
    <h1 style="font-size:1.35rem;text-align:center">Admin</h1>
    <p class="sub" style="text-align:center;margin-bottom:1.25rem">Team access only</p>
    <form method="post" action="/admin/login">
      <label for="username">Username</label>
      <input id="username" name="username" type="text" autocomplete="username" required autofocus />
      <label for="password" style="margin-top:0.85rem">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required />
      <button type="submit" style="width:100%;margin-top:1.25rem">Sign in</button>
    </form>
    ${errBlock}
  </div>
  </div>
</body>
</html>`;
}

export function dashboardPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Wall⍟Star Admin</title>${HEAD_ICONS}
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <div class="stars" aria-hidden="true"></div>
  <div class="wrap">
    <header>
      <div class="logo"><span class="accent">✪</span> Wall<span class="accent">⍟</span>Star <span class="badge">Admin</span></div>
      <form method="post" action="/admin/logout" style="margin:0"><button type="submit" class="btn-ghost">Sign out</button></form>
    </header>
    <h1>Operations</h1>
    <p class="sub">Live metrics from Postgres and this dyno. Refreshes every 30s.</p>
    <div id="panels">
      <p class="sub">Loading…</p>
    </div>
  </div>
  <script>
    async function refresh() {
      const res = await fetch('/admin/api/stats', { credentials: 'same-origin' });
      if (res.status === 401) { window.location.href = '/admin/login'; return; }
      const data = await res.json();
      const c = data.counts;
      const svc = data.service;
      const dep = data.deploy;
      const errs = data.recentErrors || [];
      const errRows = errs.length ? errs.map(function(e) {
        return '<tr><td>' + e.at.slice(11,19) + '</td><td>' + e.method + '</td><td>' + e.path + '</td><td>' + e.statusCode + '</td><td>' + (e.durationMs||0) + 'ms</td></tr>';
      }).join('') : '<tr><td colspan="5" style="color:var(--muted)">No recent 4xx/5xx on this dyno</td></tr>';
      document.getElementById('panels').innerHTML =
        '<div class="card"><h2>Service health</h2>' +
        '<p>' + pill(svc.status === 'ok', 'Healthy', 'Degraded') + ' &nbsp; Uptime ' + fmtUptime(svc.uptimeSeconds) + '</p>' +
        '<p style="margin:0.5rem 0 0;font-size:0.85rem;color:var(--muted)">Started ' + svc.startedAt + ' · env ' + svc.nodeEnv + '</p></div>' +
        '<div class="card"><h2>Deploy</h2><p style="margin:0"><code>' + (dep.gitSha || '—') + '</code></p>' +
        '<p style="margin:0.5rem 0 0;font-size:0.85rem;color:var(--muted)">Heroku release ' + (dep.herokuRelease || '—') + '</p></div>' +
        '<div class="card"><h2>Database</h2><p>' + pill(data.database.connected, 'Connected', 'Disconnected') + '</p></div>' +
        '<div class="card"><h2>Counts</h2><div class="grid">' +
        stat('Invites', c.invites) + stat('Invite uses', c.inviteUses) + stat('Sets logged', c.setRecords) +
        stat('Players', c.playerProfiles) + stat('Devices', c.playerDevices) + stat('Idempotency keys', c.idempotencyKeys) +
        stat('Published games', c.gamesPublished) + stat('Audit logs', c.auditLogs) +
        '</div></div>' +
        '<div class="card"><h2>Recent errors (this dyno)</h2><table><thead><tr><th>Time</th><th>Method</th><th>Path</th><th>Status</th><th>Ms</th></tr></thead><tbody>' + errRows + '</tbody></table></div>';
    }
    function stat(label, val) {
      return '<div><div class="stat">' + val + '</div><div class="stat-label">' + label + '</div></div>';
    }
    function pill(ok, okText, badText) {
      return '<span class="pill ' + (ok ? 'ok' : 'bad') + '">' + (ok ? okText : badText) + '</span>';
    }
    function fmtUptime(sec) {
      var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
      return h + 'h ' + m + 'm ' + s + 's';
    }
    refresh();
    setInterval(refresh, 30000);
  </script>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function adminNotConfiguredPage(): string {
  return loginPage("Admin login is not configured. Set ADMIN_USERNAME and ADMIN_PASSWORD on the server.");
}