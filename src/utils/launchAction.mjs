// ── Home-screen shortcuts ──
//
// public/manifest.json lists shortcuts shown when the installed app's icon is
// long-pressed (or right-clicked). Pages are opened through the hash the app
// already routes on ("/#/data"). "New entry" cannot be a page, so its URL is
// "/?action=new": the app opens the new-entry form and removes the parameter,
// so a reload does not open the form again.

const ACTIONS = new Set(['new']);

/** The action named in a query string ("?action=new" → 'new'), or null. */
export function readLaunchAction(search) {
  const action = new URLSearchParams(String(search || '')).get('action');
  return ACTIONS.has(action) ? action : null;
}

/** The same address without the action parameter; other parameters and the hash are kept. */
export function withoutLaunchAction(pathname, search, hash) {
  const params = new URLSearchParams(String(search || ''));
  params.delete('action');
  const rest = params.toString();
  return `${pathname || '/'}${rest ? `?${rest}` : ''}${hash || ''}`;
}
