/** Admin HTML shells — Wall ✪ Star theme (glyph U+272A), Chart.js on charts page. ~Nas (probably): "HTML in the light, JSON in the fight." */

export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const HEAD_ICONS = `
  <link rel="icon" href="/admin/favicon.ico" sizes="any" />
  <link rel="apple-touch-icon" href="/admin/apple-touch-icon.png" />`;

const NAV_LINKS: Array<{ href: string; label: string; key: string }> = [
  { href: "/admin", label: "Overview", key: "overview" },
  { href: "/admin/charts", label: "Charts", key: "charts" },
  { href: "/admin/games", label: "Games", key: "games" },
  { href: "/admin/communities", label: "Squads", key: "communities" },
  { href: "/admin/invites", label: "Invites", key: "invites" },
  { href: "/admin/sets", label: "Sets", key: "sets" },
  { href: "/admin/players", label: "Players", key: "players" },
  { href: "/admin/devices", label: "Devices", key: "devices" },
  { href: "/admin/audit-logs", label: "Audit", key: "audit" },
];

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
  .wrap { position: relative; max-width: 1120px; margin: 0 auto; padding: 1.5rem 1.25rem 3rem; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; flex-wrap: wrap; }
  .logo { display: flex; align-items: center; gap: 0.65rem; font-weight: 700; font-size: 1.25rem; letter-spacing: 0.02em; }
  .logo span.accent { color: var(--accent); }
  .badge { font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.12em; color: var(--muted); border: 1px solid var(--border); padding: 0.2rem 0.5rem; border-radius: 999px; }
  nav.admin-nav {
    display: flex; flex-wrap: wrap; gap: 0.35rem; margin-bottom: 1.5rem;
    padding: 0.5rem; background: var(--surface); border: 1px solid var(--border); border-radius: 10px;
  }
  nav.admin-nav a {
    color: var(--muted); text-decoration: none; font-size: 0.85rem; font-weight: 600;
    padding: 0.35rem 0.65rem; border-radius: 6px;
  }
  nav.admin-nav a:hover { color: var(--text); background: #1a1228; }
  nav.admin-nav a.active { color: #fff; background: linear-gradient(135deg, var(--accent-dim), var(--accent)); }
  h1 { margin: 0 0 0.25rem; font-size: 1.75rem; }
  .sub { color: var(--muted); margin: 0 0 1.25rem; }
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 1.25rem 1.35rem;
    margin-bottom: 1rem;
  }
  .card h2 { margin: 0 0 0.75rem; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
  .grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); }
  .grid-charts { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); }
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
  tr.clickable { cursor: pointer; }
  tr.clickable:hover td { background: #1a1228; }
  .login-box { max-width: 380px; margin: 4rem auto; }
  code, .mono { font-size: 0.8rem; color: var(--muted); word-break: break-all; font-family: ui-monospace, monospace; }
  .pager { display: flex; gap: 0.5rem; align-items: center; margin-top: 1rem; flex-wrap: wrap; }
  .chart-box { position: relative; height: 220px; }
  dl.detail { margin: 0; display: grid; grid-template-columns: 140px 1fr; gap: 0.35rem 1rem; font-size: 0.9rem; }
  dl.detail dt { color: var(--muted); margin: 0; }
  dl.detail dd { margin: 0; }
`;

function navHtml(activeKey: string): string {
  return `<nav class="admin-nav" aria-label="Admin sections">${NAV_LINKS.map(
    (l) =>
      `<a href="${l.href}" class="${l.key === activeKey ? "active" : ""}">${escapeHtml(l.label)}</a>`,
  ).join("")}</nav>`;
}

function adminShell(
  activeKey: string,
  title: string,
  body: string,
  extraHead = "",
  script = "",
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Wall ✪ Star Admin</title>${HEAD_ICONS}
  <style>${SHARED_STYLES}</style>${extraHead}
</head>
<body>
  <div class="stars" aria-hidden="true"></div>
  <div class="wrap">
    <header>
      <div class="logo">Wall <span class="accent" aria-hidden="true">✪</span> Star <span class="badge">Admin</span></div>
      <form method="post" action="/admin/logout" style="margin:0"><button type="submit" class="btn-ghost">Sign out</button></form>
    </header>
    ${navHtml(activeKey)}
    ${body}
  </div>
  ${script}
</body>
</html>`;
}

export function loginPage(error?: string): string {
  const errBlock = error ? `<p class="err-msg" role="alert">${escapeHtml(error)}</p>` : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Wall ✪ Star Admin — Sign in</title>${HEAD_ICONS}
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <div class="stars" aria-hidden="true"></div>
  <div class="wrap login-box">
    <div class="logo" style="justify-content:center;margin-bottom:1.5rem">
      Wall <span class="accent" aria-hidden="true">✪</span> Star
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

export function adminNotConfiguredPage(): string {
  return loginPage("Admin login is not configured. Set ADMIN_USERNAME and ADMIN_PASSWORD on the server.");
}

export function dashboardPage(): string {
  const body = `
    <h1>Operations</h1>
    <p class="sub">Live metrics from Postgres and this dyno. Browse resources in the nav · <a href="/admin/charts" style="color:var(--accent)">Charts</a></p>
    <div id="panels"><p class="sub">Loading…</p></div>`;
  const script = `<script>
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
  </script>`;
  return adminShell("overview", "Operations", body, "", script);
}

export function chartsPage(): string {
  const body = `
    <h1>Activity charts</h1>
    <p class="sub">Postgres aggregates (daily / hourly where available) · dyno 4xx/5xx from this instance</p>
    <div class="grid-charts" id="chart-cards"><p class="sub">Loading charts…</p></div>`;
  const extraHead = `<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js" crossorigin="anonymous"></script>`;
  const script = `<script>
    const chartTheme = {
      grid: 'rgba(232,42,140,0.12)',
      tick: '#9b8fad',
      line: '#E82A8C',
      fill: 'rgba(232,42,140,0.25)',
      bar: '#E82A8C',
      bar2: '#a81d64',
      warn: '#f5c542',
      ok: '#3dd68c',
    };
  function makeCard(title, canvasId) {
    return '<div class="card"><h2>' + title + '</h2><div class="chart-box"><canvas id="' + canvasId + '"></canvas></div></div>';
  }
  function lineChart(id, labels, data, label) {
    const ctx = document.getElementById(id);
    if (!ctx) return;
    new Chart(ctx, {
      type: 'line',
      data: {
        labels: labels,
        datasets: [{ label: label, data: data, borderColor: chartTheme.line, backgroundColor: chartTheme.fill, tension: 0.35, fill: true }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { labels: { color: chartTheme.tick } } },
        scales: {
          x: { ticks: { color: chartTheme.tick, maxRotation: 45 }, grid: { color: chartTheme.grid } },
          y: { ticks: { color: chartTheme.tick }, grid: { color: chartTheme.grid }, beginAtZero: true }
        }
      }
    });
  }
  function barChart(id, labels, data, label, color) {
    const ctx = document.getElementById(id);
    if (!ctx) return;
    new Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [{ label: label, data: data, backgroundColor: color || chartTheme.bar }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { labels: { color: chartTheme.tick } } },
        scales: {
          x: { ticks: { color: chartTheme.tick, maxRotation: 45 }, grid: { display: false } },
          y: { ticks: { color: chartTheme.tick }, grid: { color: chartTheme.grid }, beginAtZero: true }
        }
      }
    });
  }
  function buckets(series) {
    const labels = series.map(function(b) { return b.bucket; });
    const data = series.map(function(b) { return b.count; });
    return { labels: labels, data: data };
  }
  async function load() {
    const res = await fetch('/admin/api/charts/overview', { credentials: 'same-origin' });
    if (res.status === 401) { window.location.href = '/admin/login'; return; }
    const d = await res.json();
    document.getElementById('chart-cards').innerHTML =
      makeCard('Sets per day (14d)', 'c-sets-d') +
      makeCard('Sets per hour (48h)', 'c-sets-h') +
      makeCard('Player signups / claims (daily)', 'c-signups') +
      makeCard('Game sessions started (daily)', 'c-sessions') +
      makeCard('Squad joins (daily)', 'c-joins') +
      makeCard('API idempotency 4xx+ (daily)', 'c-idem-err') +
      makeCard('Dyno 4xx/5xx (hourly, this instance)', 'c-dyno-err');
    var s1 = buckets(d.setsDaily); lineChart('c-sets-d', s1.labels, s1.data, 'Sets');
    var s2 = buckets(d.setsHourly); lineChart('c-sets-h', s2.labels, s2.data, 'Sets');
    var s3 = buckets(d.playerSignupsDaily); barChart('c-signups', s3.labels, s3.data, 'New players', chartTheme.ok);
    var s4 = buckets(d.gameSessionsDaily); barChart('c-sessions', s4.labels, s4.data, 'Sessions', chartTheme.bar2);
    var s5 = buckets(d.communityJoinsDaily); barChart('c-joins', s5.labels, s5.data, 'Joins', chartTheme.line);
    var s6 = buckets(d.idempotencyErrorsDaily); barChart('c-idem-err', s6.labels, s6.data, 'Errors', chartTheme.warn);
    var s7 = buckets(d.dynoErrorsHourly); lineChart('c-dyno-err', s7.labels, s7.data, 'Dyno errors');
  }
  load();
  </script>`;
  return adminShell("charts", "Charts", body, extraHead, script);
}

type ListPageConfig = {
  activeKey: string;
  title: string;
  subtitle: string;
  apiPath: string;
  detailPathPrefix?: string;
  columns: Array<{ key: string; label: string }>;
  rowCellsScript: string;
};

function resourceListPage(cfg: ListPageConfig): string {
  const body = `
    <h1>${escapeHtml(cfg.title)}</h1>
    <p class="sub">${escapeHtml(cfg.subtitle)}</p>
    <div class="card">
      <table><thead><tr>${cfg.columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join("")}</tr></thead>
      <tbody id="rows"><tr><td colspan="${cfg.columns.length}">Loading…</td></tr></tbody></table>
      <div class="pager"><button type="button" class="btn-ghost" id="prev">Previous</button>
      <span id="page-meta" class="mono"></span><button type="button" class="btn-ghost" id="next">Next</button></div>
    </div>`;
  const script = `<script>
    var offset = 0, limit = 25, total = 0;
    var apiPath = ${JSON.stringify(cfg.apiPath)};
    var detailPrefix = ${JSON.stringify(cfg.detailPathPrefix ?? "")};
    function rowCells(item) { ${cfg.rowCellsScript} }
    async function load() {
      var res = await fetch(apiPath + '?limit=' + limit + '&offset=' + offset, { credentials: 'same-origin' });
      if (res.status === 401) { window.location.href = '/admin/login'; return; }
      var data = await res.json();
      total = data.pagination.total;
      var rows = data.items.map(function(item) {
        var cls = detailPrefix ? ' class="clickable"' : '';
        var href = detailPrefix ? ' data-href="' + detailPrefix + encodeURIComponent(item.id) + '"' : '';
        return '<tr' + cls + href + '>' + rowCells(item) + '</tr>';
      }).join('');
      document.getElementById('rows').innerHTML = rows || '<tr><td colspan="${cfg.columns.length}" style="color:var(--muted)">No rows</td></tr>';
      document.querySelectorAll('tr.clickable').forEach(function(tr) {
        tr.addEventListener('click', function() { window.location.href = tr.getAttribute('data-href'); });
      });
      document.getElementById('page-meta').textContent = (offset + 1) + '–' + Math.min(offset + limit, total) + ' of ' + total;
      document.getElementById('prev').disabled = offset <= 0;
      document.getElementById('next').disabled = offset + limit >= total;
    }
    document.getElementById('prev').addEventListener('click', function() { offset = Math.max(0, offset - limit); load(); });
    document.getElementById('next').addEventListener('click', function() { offset += limit; load(); });
    load();
  </script>`;
  return adminShell(cfg.activeKey, cfg.title, body, "", script);
}

export function gamesListPage(): string {
  return resourceListPage({
    activeKey: "games",
    title: "Games",
    subtitle: "Published catalog and drafts · JSON at GET /admin/api/games",
    apiPath: "/admin/api/games",
    detailPathPrefix: "/admin/games/",
    columns: [
      { key: "title", label: "Title" },
      { key: "slug", label: "Slug" },
      { key: "published", label: "Live" },
      { key: "sets", label: "Sets" },
    ],
    rowCellsScript: `return '<td>' + item.title + '</td><td class="mono">' + item.slug + '</td><td>' + (item.published ? '✓' : '—') + '</td><td>' + item.setCount + '</td>';`,
  });
}

export function communitiesListPage(): string {
  return resourceListPage({
    activeKey: "communities",
    title: "Squads / communities",
    subtitle: "Groups tied to invites and games · GET /admin/api/communities",
    apiPath: "/admin/api/communities",
    detailPathPrefix: "/admin/communities/",
    columns: [
      { key: "name", label: "Name" },
      { key: "slug", label: "Slug" },
      { key: "members", label: "Members" },
      { key: "games", label: "Games" },
    ],
    rowCellsScript: `return '<td>' + item.name + '</td><td class="mono">' + item.slug + '</td><td>' + item.memberCount + '</td><td>' + item.gameCount + '</td>';`,
  });
}

export function invitesListPage(): string {
  return resourceListPage({
    activeKey: "invites",
    title: "Invites",
    subtitle: "Invite codes, use counts, squad links · GET /admin/api/invites",
    apiPath: "/admin/api/invites",
    detailPathPrefix: "/admin/invites/",
    columns: [
      { key: "code", label: "Code" },
      { key: "status", label: "Status" },
      { key: "uses", label: "Uses" },
      { key: "community", label: "Squad" },
    ],
    rowCellsScript: `return '<td class="mono">' + item.code + '</td><td>' + item.status + '</td><td>' + item.useCount + (item.maxUses != null ? ' / ' + item.maxUses : '') + '</td><td>' + (item.communityName || '—') + '</td>';`,
  });
}

export function setsListPage(): string {
  return resourceListPage({
    activeKey: "sets",
    title: "Set submissions",
    subtitle: "Uploaded sets from clients · GET /admin/api/sets",
    apiPath: "/admin/api/sets",
    detailPathPrefix: "/admin/sets/",
    columns: [
      { key: "when", label: "Uploaded" },
      { key: "game", label: "Game" },
      { key: "player", label: "Player" },
      { key: "reps", label: "Reps" },
    ],
    rowCellsScript: `return '<td>' + item.uploadedAt.slice(0,19) + '</td><td>' + item.gameTitle + '</td><td>' + item.playerDisplayName + '</td><td>' + item.repCount + '</td>';`,
  });
}

export function playersListPage(): string {
  return resourceListPage({
    activeKey: "players",
    title: "Player profiles",
    subtitle: "Claimed profiles and COPPA flags · GET /admin/api/players",
    apiPath: "/admin/api/players",
    detailPathPrefix: "/admin/players/",
    columns: [
      { key: "name", label: "Display name" },
      { key: "u13", label: "Under 13" },
      { key: "devices", label: "Devices" },
      { key: "sets", label: "Sets" },
    ],
    rowCellsScript: `return '<td>' + item.displayName + '</td><td>' + (item.isUnder13 ? 'yes' : 'no') + '</td><td>' + item.deviceCount + '</td><td>' + item.setCount + '</td>';`,
  });
}

export function devicesListPage(): string {
  return resourceListPage({
    activeKey: "devices",
    title: "Devices",
    subtitle: "Install IDs per player · GET /admin/api/devices",
    apiPath: "/admin/api/devices",
    detailPathPrefix: "/admin/players/",
    columns: [
      { key: "player", label: "Player" },
      { key: "platform", label: "Platform" },
      { key: "last", label: "Last seen" },
    ],
    rowCellsScript: `return '<td>' + item.playerDisplayName + '</td><td>' + item.platform + '</td><td>' + item.lastSeenAt.slice(0,19) + '</td>';`,
  });
}

export function auditLogsListPage(): string {
  return resourceListPage({
    activeKey: "audit",
    title: "Audit log",
    subtitle: "Household audit highlights · GET /admin/api/audit-logs",
    apiPath: "/admin/api/audit-logs",
    columns: [
      { key: "when", label: "When" },
      { key: "action", label: "Action" },
      { key: "actor", label: "Actor" },
    ],
    rowCellsScript: `return '<td>' + item.createdAt.slice(0,19) + '</td><td>' + item.action + '</td><td>' + item.actorType + (item.actorId ? ' · ' + item.actorId : '') + '</td>';`,
  });
}

function detailPage(
  activeKey: string,
  title: string,
  apiPath: string,
  activityPath: string | null,
  renderDetailScript: string,
): string {
  const body = `
    <p><a href="javascript:history.back()" class="btn btn-ghost" style="margin-bottom:1rem">← Back</a></p>
    <h1>${escapeHtml(title)}</h1>
    <div id="detail"><p class="sub">Loading…</p></div>
    <div id="activity"></div>`;
  const extraHead =
    activityPath != null
      ? `<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js" crossorigin="anonymous"></script>`
      : "";
  const script = `<script>
    (function() {
      var parts = window.location.pathname.split('/');
      var id = parts[parts.length - 1];
      var apiPath = ${JSON.stringify(apiPath)};
      var activityPath = ${JSON.stringify(activityPath)};
      async function load() {
        var res = await fetch(apiPath.replace(':id', id), { credentials: 'same-origin' });
        if (res.status === 401) { window.location.href = '/admin/login'; return; }
        if (res.status === 404) { document.getElementById('detail').innerHTML = '<p class="err-msg">Not found</p>'; return; }
        var item = await res.json();
        document.getElementById('detail').innerHTML = ${renderDetailScript};
        if (!activityPath) { return; }
        var actRes = await fetch(activityPath.replace(':id', id), { credentials: 'same-origin' });
        if (!actRes.ok) { return; }
        var act = await actRes.json();
        var totals = Object.keys(act.totals).map(function(k) {
          return '<div><div class="stat">' + act.totals[k] + '</div><div class="stat-label">' + k + '</div></div>';
        }).join('');
        var html = '<div class="card"><h2>Activity</h2><div class="grid">' + totals + '</div>';
        var series = act.series.setsDaily.length ? act.series.setsDaily : act.series.signupsDaily;
        if (series && series.length) {
          html += '<div class="chart-box" style="margin-top:1rem"><canvas id="act-chart"></canvas></div>';
        }
        html += '</div>';
        document.getElementById('activity').innerHTML = html;
        if (series && series.length && window.Chart) {
          var labels = series.map(function(b){ return b.bucket; }).reverse();
          var data = series.map(function(b){ return b.count; }).reverse();
          new Chart(document.getElementById('act-chart'), {
            type: 'bar',
            data: { labels: labels, datasets: [{ label: 'Daily', data: data, backgroundColor: '#E82A8C' }] },
            options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }
          });
        }
      }
      load();
    })();
  </script>`;
  return adminShell(activeKey, title, body, extraHead, script);
}

export function gameDetailPage(): string {
  return detailPage(
    "games",
    "Game detail",
    "/admin/api/games/:id",
    "/admin/api/games/:id/activity",
    `'<div class="card"><dl class="detail">' +
      '<dt>Title</dt><dd>' + item.title + '</dd>' +
      '<dt>Slug</dt><dd class="mono">' + item.slug + '</dd>' +
      '<dt>Client game ID</dt><dd class="mono">' + (item.clientGameId || '—') + '</dd>' +
      '<dt>Published</dt><dd>' + item.published + '</dd>' +
      '<dt>Routine</dt><dd>' + (item.routineTitle || '—') + '</dd>' +
      '<dt>Squads</dt><dd>' + (item.communitySlugs.join(', ') || '—') + '</dd>' +
      '<dt>Sessions / sets</dt><dd>' + item.sessionCount + ' / ' + item.setCount + '</dd>' +
      '</dl></div>'`,
  );
}

export function inviteDetailPage(): string {
  return detailPage(
    "invites",
    "Invite detail",
    "/admin/api/invites/:id",
    "/admin/api/invites/:id/activity",
    `'<div class="card"><dl class="detail">' +
      '<dt>Code</dt><dd class="mono">' + item.code + '</dd>' +
      '<dt>Status</dt><dd>' + item.status + '</dd>' +
      '<dt>Uses</dt><dd>' + item.useCount + (item.maxUses != null ? ' / ' + item.maxUses : '') + '</dd>' +
      '<dt>Squad</dt><dd>' + (item.communityName || '—') + '</dd>' +
      '<dt>Linked game</dt><dd>' + (item.linkedGameTitle || '—') + '</dd>' +
      '<dt>Expires</dt><dd>' + (item.expiresAt || '—') + '</dd>' +
      '</dl></div>'`,
  );
}

export function communityDetailPage(): string {
  return detailPage(
    "communities",
    "Squad detail",
    "/admin/api/communities/:id",
    null,
    `'<div class="card"><dl class="detail">' +
      '<dt>Name</dt><dd>' + item.name + '</dd>' +
      '<dt>Slug</dt><dd class="mono">' + item.slug + '</dd>' +
      '<dt>Members</dt><dd>' + item.memberCount + '</dd>' +
      '<dt>Games</dt><dd>' + item.gameTitles.join(', ') + '</dd>' +
      '</dl></div>'`,
  );
}

export function setDetailPage(): string {
  return detailPage(
    "sets",
    "Set detail",
    "/admin/api/sets/:id",
    null,
    `'<div class="card"><dl class="detail">' +
      '<dt>Player</dt><dd>' + item.playerDisplayName + '</dd>' +
      '<dt>Game</dt><dd>' + item.gameTitle + '</dd>' +
      '<dt>Reps</dt><dd>' + item.repCount + '</dd>' +
      '<dt>Duration</dt><dd>' + (item.durationSeconds == null ? '—' : item.durationSeconds + 's') + '</dd>' +
      '<dt>Uploaded</dt><dd>' + item.uploadedAt + '</dd>' +
      '<dt>Client set ID</dt><dd class="mono">' + item.clientSetId + '</dd>' +
      '</dl></div>'`,
  );
}

export function playerDetailPage(): string {
  return detailPage(
    "players",
    "Player detail",
    "/admin/api/players/:id",
    null,
    `'<div class="card"><dl class="detail">' +
      '<dt>Display name</dt><dd>' + item.displayName + '</dd>' +
      '<dt>Under 13</dt><dd>' + item.isUnder13 + '</dd>' +
      '<dt>Sets logged</dt><dd>' + item.setCount + '</dd>' +
      '<dt>Devices</dt><dd>' + item.devices.map(function(d){ return d.platform + ' · ' + d.lastSeenAt.slice(0,10); }).join('<br/>') + '</dd>' +
      '</dl></div>'`,
  );
}