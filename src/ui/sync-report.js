// Keep gateway payloads and user credentials out of the presentation layer.
const advice = {
  'expired-session': 'Sign in again in DB settings.',
  'access-denied': 'Check your project access with the administrator.',
  'table-missing': 'Ask the administrator to check the registry setup.',
  'duplicate-tag': 'Resolve duplicate UNIQUE TAG values before syncing.',
  'invalid-identity': 'Check IFC GlobalIds and duplicate UNIQUE TAG values.',
  'invalid-global-id': 'Check the listed GlobalIds in the source IFC.',
  'invalid-preview': 'Check the selected source and registry row versions.',
  'conflict': 'Compare the latest DB values with your local edits before saving.',
  'stale': 'The model or selection changed. Check the active source and start again.',
  'partial-write': 'Review the affected batch and compare again before saving.',
  'unknown-outcome': 'The database did not confirm the write. Compare again before saving.',
  'offline': 'Reconnect to the internet and try again.',
  'timeout': 'The request timed out. Check your connection.',
  'network': 'The request failed. Check the connection and project settings.',
  'incomplete-apply': 'Some changes could not be verified. Check the model before syncing again.',
  'pull-warning': 'Check the selected source and review skipped changes.',
};

const causes = new Map([
  ['FORBIDDEN', 'access-denied'], [403, 'access-denied'], [401, 'expired-session'],
  ['STALE_CONFLICT', 'conflict'], ['CONFLICT', 'conflict'], [409, 'conflict'],
  ['MIGRATION_REQUIRED', 'table-missing'], [404, 'table-missing'],
  ['TIMEOUT', 'timeout'], ['NETWORK_ERROR', 'network'], ['OFFLINE', 'offline'],
  ['UNVERIFIED_WRITE', 'unknown-outcome'], ['23505', 'conflict'],
  ['AMBIGUOUS_READ', 'invalid-preview'], ['TRUNCATED_READ', 'invalid-preview'],
  ['MISSING_VERSION', 'invalid-preview'],
]);

export function describeSync(kind, outcome, eligible = []) {
  const { result, error } = outcome;
  const reason = kind === 'pull' && result.ok && outcome.tone === 'warning' ? 'pull-warning' : result.reason;
  if (!Object.hasOwn(advice, reason)) return null;
  const cause = causes.get(error?.code) || causes.get(error?.status) || reason;
  if (reason === 'pull-warning' && !result.plan) return null;
  const { committedCount, failedCount, unsentCount, unknownOutcome, plan } = result;
  const counts = committedCount != null
    ? [committedCount + ' saved', failedCount + (unknownOutcome ? ' unconfirmed' : ' failed'), unsentCount + ' unsent'].join(' · ')
    : outcome.toastMessage.split(' · ').slice(1).join(' · ') || outcome.toastMessage;
  const groups = new Map();
  const index = new Map(eligible.map(row => [row.globalId, row]));
  function add(label, row) {
    const gid = row.ifcGlobalId || row.globalId;
    const item = index.get(gid) || row;
    const tag = item.elementTag || item.uniqueTag;
    const name = [tag, item.localId != null ? '#' + item.localId : gid].filter(Boolean).join(' · ');
    if (!name) return;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push({ name, gid, localId: item.localId });
  }
  for (const row of result.errors || plan?.conflictRows || []) {
    add((row.reason || row.conflictKind || reason).replaceAll('-', ' '), row);
  }
  for (const row of error?.partial?.failedRows || []) add(unknownOutcome ? 'Unconfirmed batch' : 'Failed batch', row);
  for (const row of error?.partial?.unsentRows || []) add('Unsent', row);
  for (const globalId of plan?.summary?.unmatchedGlobalIds || []) add('No DB row', { globalId });
  for (const globalId of plan?.summary?.skippedIds || []) add('Existing value kept', { globalId });
  const state = unknownOutcome ? 'Unconfirmed' : committedCount ? 'Partial' : result.ok ? 'Review' : 'Failed';
  const technical = [reason, causes.has(error?.code) && error.code,
    Number.isInteger(error?.status) && error.status > 0 && 'HTTP ' + error.status].filter(Boolean).join(' · ');
  return { title: (kind === 'push' ? 'To DB' : 'From DB') + ' · ' + state, counts, groups, technical,
    action: unknownOutcome ? advice[reason] : advice[cause] };
}

export function showSyncReport(report, { locate, retry, retryLabel }) {
  const root = document.createElement('section');
  root.id = 'tray-sync-report';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', report.title);
  root.style.cssText = 'position:fixed;bottom:56px;right:14px;z-index:281;width:min(342px,calc(100vw - 28px));' +
    'box-sizing:border-box;max-height:60vh;overflow:auto;padding:14px;background:#172333;color:#f1f5f9;' +
    'border:1px solid #475569;border-radius:10px;box-shadow:0 8px 28px #0005;font:13px/1.5 system-ui;overflow-wrap:anywhere';
  function node(parent, type, text, css = '') {
    const el = document.createElement(type);
    el.textContent = text;
    el.style.cssText = css;
    parent.appendChild(el);
    return el;
  }
  function button(parent, label, click) {
    const el = node(parent, 'button', label, 'cursor:pointer;background:#33485f;color:white;border:0;border-radius:5px;padding:5px 10px;font:inherit');
    el.type = 'button';
    el.addEventListener('click', click);
  }
  const close = () => root.remove();
  const heading = node(root, 'div', '', 'display:flex;align-items:center;justify-content:space-between');
  node(heading, 'strong', report.title, 'color:#ffca83;font-size:15px');
  button(heading, 'Close', close);
  node(root, 'div', report.counts, 'margin-top:6px;font-weight:600').setAttribute('role', 'status');
  node(root, 'div', report.action, 'margin:6px 0;color:#cbd5e1');
  for (const [label, rows] of report.groups) {
    const list = node(root, 'details', '', 'margin-top:6px');
    node(list, 'summary', label + ' (' + rows.length + ')', 'cursor:pointer');
    let offset = 0;
    function more() {
      for (const row of rows.slice(offset, offset + 20)) {
        const line = node(list, 'div', '', 'display:flex;align-items:center;justify-content:space-between;gap:6px;margin:4px 0');
        node(line, 'span', row.name).title = row.gid || '';
        if (row.localId != null && locate) button(line, 'Locate', () => locate(row.localId));
      }
      offset += 20;
      if (offset < rows.length) button(list, 'Show more', e => { e.currentTarget.remove(); more(); });
    }
    list.addEventListener('toggle', () => { if (list.open && !offset) more(); });
  }
  const details = node(root, 'details', '', 'color:#b4c4d6;margin:8px 0');
  node(details, 'summary', 'Technical details', 'cursor:pointer');
  node(details, 'code', report.technical);
  if (retry) button(root, retryLabel, retry);
  document.body.appendChild(root);
  return close;
}
