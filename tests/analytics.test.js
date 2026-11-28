'use strict';
// /analytics, its page picker, and the one-page commands, with the network and Discord faked.
// Run: node tests/analytics.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { PAGES, GROUPS, find, search, DRAWN, isDrawn } = require('../modules/analyticsPages');
const { buildUrl, fetchImage, SiteImageError } = require('../modules/siteImage');
const analytics = require('../commands/analytics');

(async () => {
  process.env.WEBSITE_URL = 'https://example.test/';
  const png = Buffer.from([137, 80, 78, 71]);

  // ── the page list ──
  assert.ok(PAGES.length >= 50);
  assert.strictEqual(new Set(PAGES.map(p => p.key)).size, PAGES.length, 'keys are unique');
  const groupKeys = new Set(GROUPS.map(g => g[0]));
  for (const p of PAGES) {
    assert.match(p.key, /^[a-z][a-z-]*$/);
    assert.ok(groupKeys.has(p.group), `${p.key}: known group`);
    assert.ok(p.path === '/dashboard' || p.path.startsWith('/dashboard/'), `${p.key}: analytics path`);
    assert.ok(p.label.length > 1 && p.label.length <= 40);
  }
  for (const k of ['traffic', 'store', 'site-health']) assert.strictEqual(find(k), null, `${k} is never offered`);
  assert.strictEqual(find('tierlist').path, '/dashboard/tierlist');
  assert.strictEqual(find(undefined), null);
  assert.strictEqual(find('__proto__'), null);

  // Same list as the website's, when its folder sits next to this one (they are copies and must not drift).
  const siteFile = path.join(__dirname, '..', '..', 'primal-website', 'lib', 'botImage', 'pages.js');
  if (fs.existsSync(siteFile)) {
    const src = fs.readFileSync(siteFile, 'utf8');
    const site = [...src.matchAll(/P\('([^']+)', '([^']+)', '([^']+)', '([^']+)'/g)].map(m => ({ key: m[1], label: m[2], path: m[3], group: m[4] }));
    assert.deepStrictEqual(PAGES, site, 'the bot and the website list the same pages');
  } else console.log('(website folder not next to this one: copy check skipped)');

  // ── the picker ──
  const all = search('');
  assert.strictEqual(all.length, 25, 'Discord shows at most 25');
  assert.ok(all.every(c => c.name.length <= 100 && find(c.value)));
  assert.strictEqual(search(undefined).length, 25);
  assert.strictEqual(search('tier')[0].value, 'tierlist', 'a word that starts with the search comes first');
  assert.ok(search('peak').some(c => c.value === 'peak-times'));
  assert.ok(search('PEAK').some(c => c.value === 'peak-times'), 'case does not matter');
  assert.ok(search('rank').map(c => c.value).includes('rank-race'));
  assert.deepStrictEqual(search('zzzzzz'), []);
  assert.strictEqual(search('a', 5).length, 5);
  assert.ok(search('balance').length > 0, 'the group name finds its pages');
  assert.ok(search('  tier  ').length > 0, 'spaces are ignored');
  assert.deepStrictEqual(search('item twins').map(c => c.value), ['item-twins'], 'a key with a dash matches words with a space');

  // ── /analytics ──
  const options = analytics.data.toJSON().options;
  assert.strictEqual(options.length, 1);
  assert.strictEqual(options[0].name, 'page'); assert.strictEqual(options[0].required, true); assert.strictEqual(options[0].autocomplete, true);

  const interaction = (page, focused = '') => {
    const sent = [];
    return { sent, options: { getString: () => page, getFocused: () => focused }, deferReply: async () => sent.push('defer'), editReply: async x => sent.push(x), reply: async x => sent.push({ replied: x }), respond: async c => sent.push({ choices: c }) };
  };
  const ac = interaction(null, 'weather');
  await analytics.autocomplete(ac);
  assert.deepStrictEqual(ac.sent[0].choices.map(c => c.value), ['weather']);

  let asked = [];
  const ok = interaction('tierlist');
  await analytics.execute(ok, { fetchImage: async p => { asked.push(p); return png; } });
  assert.deepStrictEqual(asked, [{ kind: 'shot', page: 'tierlist' }]);
  assert.strictEqual(ok.sent[0], 'defer'); assert.strictEqual(ok.sent.length, 2, 'one reply after the defer');
  assert.strictEqual(ok.sent[1].files[0].name, 'tierlist.png');
  const btn = ok.sent[1].components[0].components[0].data;
  assert.strictEqual(btn.url, 'https://example.test/dashboard/tierlist'); assert.strictEqual(btn.label, 'Open Tier list');

  asked = [];
  const bad = interaction('traffic');
  await analytics.execute(bad, { fetchImage: async p => { asked.push(p); return png; } });
  assert.strictEqual(asked.length, 0, 'an unknown page is refused before any download');
  assert.strictEqual(bad.sent[0].replied.ephemeral, true);
  assert.strictEqual(bad.sent.includes('defer'), false);

  const quiet = console.error; console.error = () => {};
  const down = interaction('weekly');
  await analytics.execute(down, { fetchImage: async () => { throw new SiteImageError('x', { status: 502, userMessage: 'Could not photograph that page.' }); } });
  assert.strictEqual(down.sent[1], 'Could not photograph that page.');
  const weird = interaction('weekly');
  await analytics.execute(weird, { fetchImage: async () => { throw new Error('weird'); } });
  console.error = quiet;
  assert.match(weird.sent[1], /Something went wrong/);

  // Drawn pages are asked for as cards, the rest as photos (until every page has its card).
  assert.ok([...DRAWN].every(k => find(k)), 'every drawn page is a listed page');
  assert.ok(isDrawn('glance') && !isDrawn('nope'));

  // ── the one-page commands ──
  const dir = path.join(__dirname, '..', 'commands');
  const commands = fs.readdirSync(dir).filter(f => f.endsWith('.js')).map(f => require(path.join(dir, f)));
  assert.ok(commands.every(c => c.data && c.execute), 'every file is a command');
  const names = commands.map(c => c.data.name);
  assert.strictEqual(new Set(names).size, names.length, 'no two commands share a name');
  assert.ok(names.length <= 100, 'Discord allows 100 commands');
  const singles = commands.filter(c => c.page);
  assert.ok(singles.length >= 9, 'the single-page commands are there');
  for (const c of singles) {
    const j = c.data.toJSON();
    assert.match(j.name, /^[a-z0-9_-]{1,32}$/);
    assert.ok(j.description.length >= 5 && j.description.length <= 100, `${j.name}: description length`);
    assert.strictEqual((j.options ?? []).length, 0, `${j.name}: takes no options`);
    assert.ok(find(c.page.key), `${j.name}: its page exists`);
    asked = [];
    const i = interaction(null);
    await c.execute(i, { fetchImage: async p => { asked.push(p); return png; } });
    assert.deepStrictEqual(asked, [{ kind: isDrawn(c.page.key) ? 'page' : 'shot', page: c.page.key }], `${j.name}: asks for its own page (a drawn card, or the photo until its card exists)`);
    assert.strictEqual(i.sent.length, 2);
    assert.strictEqual(i.sent[1].components[0].components[0].data.url, `https://example.test${c.page.path}`);
  }
  assert.strictEqual(new Set(singles.map(c => c.page.key)).size, singles.length, 'no page has two commands');
  assert.throws(() => require('../modules/pageCommand').pageCommand({ name: 'x', description: 'y', page: 'nope' }), /unknown analytics page/);

  // ── the signed request for a photo ──
  const NOW = Date.parse('2026-11-27T20:30:00Z');
  const u = new URL(buildUrl({ kind: 'shot', page: 'tierlist' }, { secret: 's', now: NOW }));
  assert.strictEqual(u.searchParams.get('kind'), 'shot'); assert.strictEqual(u.searchParams.get('page'), 'tierlist');
  assert.strictEqual(u.searchParams.get('g'), '10', 'a page photo is shared for ten minutes');
  // A 502 from the site shows its own sentence; other failures keep the generic one. Both are retried once.
  let n = 0;
  const reply502 = async () => { n++; return { ok: false, status: 502, json: async () => ({ error: 'Could not photograph that page.' }) }; };
  await assert.rejects(fetchImage({ kind: 'shot', page: 'weekly' }, { secret: 's', now: NOW, retryDelayMs: 1, fetchImpl: reply502 }), e => e.userMessage === 'Could not photograph that page.');
  assert.strictEqual(n, 2);
  await assert.rejects(fetchImage({ kind: 'overview' }, { secret: 's', now: NOW, retryDelayMs: 1, fetchImpl: reply502 }), e => /did not answer/.test(e.userMessage), 'other pictures keep the generic sentence');
  await assert.rejects(fetchImage({ kind: 'shot', page: 'nope' }, { secret: 's', now: NOW, fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: 'Unknown page.' }) }) }), e => e.userMessage === 'Unknown page.');
  assert.deepStrictEqual(await fetchImage({ kind: 'shot', page: 'weekly' }, { secret: 's', now: NOW, fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => png }) }), png);

  console.log('analytics: ok');
})().catch(e => { console.error(e); process.exit(1); });
