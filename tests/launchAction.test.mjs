import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readLaunchAction, withoutLaunchAction } from '../src/utils/launchAction.mjs';

test('readLaunchAction knows "new" and nothing else', () => {
  assert.equal(readLaunchAction('?action=new'), 'new');
  assert.equal(readLaunchAction('?x=1&action=new'), 'new');
  for (const other of ['', null, undefined, '?action=delete', '?action=', '?new', '?Action=new', '?action=new%20']) {
    assert.equal(readLaunchAction(other), null, String(other));
  }
});

test('withoutLaunchAction removes only the action and keeps the page', () => {
  assert.equal(withoutLaunchAction('/', '?action=new', ''), '/');
  assert.equal(withoutLaunchAction('/', '?action=new', '#/data'), '/#/data');
  assert.equal(withoutLaunchAction('/', '?a=1&action=new&b=2', '#/data'), '/?a=1&b=2#/data');
  assert.equal(withoutLaunchAction('', '', ''), '/');
});

test('every manifest shortcut has a name and a URL the app understands', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8'));
  const app = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length > 0);
  for (const shortcut of manifest.shortcuts) {
    assert.ok(shortcut.name && shortcut.url, JSON.stringify(shortcut));
    const url = new URL(shortcut.url, 'https://app.example/manifest.json');
    // Inside the manifest's scope (start_url is "/")
    assert.equal(url.origin, 'https://app.example');
    assert.equal(url.pathname, '/');
    if (url.search) {
      assert.equal(readLaunchAction(url.search), 'new', shortcut.url);
    } else {
      // A page: its key must be one the app routes
      const page = url.hash.replace('#/', '');
      assert.ok(new RegExp(`key: '${page}'`).test(app) || new RegExp(`case '${page}'`).test(app), `App.jsx has no page "${page}"`);
    }
    for (const icon of shortcut.icons || []) {
      assert.ok(fs.existsSync(new URL(`../public${icon.src}`, import.meta.url)), icon.src);
    }
  }
});
