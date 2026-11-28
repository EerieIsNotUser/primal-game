'use strict';
// /analytics, its page picker, and the one-page commands, with the network and Discord faked.
// Run: node tests/analytics.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { PAGES, GROUPS, find, search, DRAWN, isDrawn, isAlias } = require('../modules/analyticsPages');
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
    assert.deepStrictEqual(PAGES.map(({ own, ...p }) => p), site, 'the bot and the website list the same pages');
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
  assert.deepStrictEqual(options.map(o => o.name), ['page', 'type', 'days', 'item', 'weeks', 'lobby', 'time_range']);
  assert.ok(options.slice(1).every(o => !o.required), 'only the page is required');
  assert.deepStrictEqual(options[2].choices.map(c => c.value), [7, 14, 28, 56, 90]);
  assert.strictEqual(options[0].name, 'page'); assert.strictEqual(options[0].required, true); assert.strictEqual(options[0].autocomplete, true);

  const interaction = (page, focused = '', picked = {}) => {
    const sent = [];
    return { sent, options: { getString: n => (n === 'page' ? page : (picked[n] ?? null)), getInteger: n => picked[n] ?? null, getFocused: () => focused }, deferReply: async () => sent.push('defer'), editReply: async x => sent.push(x), reply: async x => sent.push({ replied: x }), respond: async c => sent.push({ choices: c }) };
  };
  const ac = interaction(null, 'weather');
  await analytics.autocomplete(ac);
  assert.deepStrictEqual(ac.sent[0].choices.map(c => c.value), ['weather']);

  let asked = [];
  const ok = interaction('tierlist');
  await analytics.execute(ok, { fetchImage: async p => { asked.push(p); return png; } });
  const base = { lobby: 'main', range: '7d', size: 'all' };
  assert.deepStrictEqual(asked, ['tiers_dino', 'tiers_weapon', 'tiers_vehicle'].map(kind => ({ kind, ...base })), 'the tier list page is the three tier list cards, never a photo');
  assert.strictEqual(ok.sent[0], 'defer'); assert.strictEqual(ok.sent.length, 2, 'one reply after the defer');
  assert.deepStrictEqual(ok.sent[1].files.map(f => f.name), ['tierlist-1.png', 'tierlist-2.png', 'tierlist-3.png']);
  const btn = ok.sent[1].components[0].components[0].data;
  assert.strictEqual(btn.url, 'https://example.test/dashboard/tierlist'); assert.strictEqual(btn.label, 'Open Tier list');

  // Options pass through: lobby and period reach an existing card, type and days reach a drawn page.
  asked = [];
  await analytics.execute(interaction('tierlist', '', { lobby: 'pro', time_range: '30d' }), { fetchImage: async p => { asked.push(p); return png; } });
  assert.ok(asked.length === 3 && asked.every(p => p.lobby === 'pro' && p.range === '30d'));
  asked = [];
  await analytics.execute(interaction('roster', '', { type: 'weapon', days: 14 }), { fetchImage: async p => { asked.push(p); return png; } });
  assert.deepStrictEqual(asked, [{ kind: 'page', page: 'roster', type: 'weapon', days: 14 }]);
  asked = [];
  await analytics.execute(interaction('roster'), { fetchImage: async p => { asked.push(p); return png; } });
  assert.deepStrictEqual(asked, [{ kind: 'page', page: 'roster' }], 'no option, no extra parameter');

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
    assert.ok((j.options ?? []).length === 0 || c.lab || ['forecast', 'rankflow'].includes(j.name), `${j.name}: takes no options`);
    assert.ok(find(c.page.key), `${j.name}: its page exists`);
    asked = [];
    const i = interaction(null);
    await c.execute(i, { fetchImage: async p => { asked.push(p); return png; } });
    if (isAlias(c.page.key)) assert.ok(asked.length >= 1 && asked.every(p => p.kind !== 'page'), `${j.name}: an existing card`);
    else assert.deepStrictEqual(asked, [{ kind: 'page', page: c.page.key }], `${j.name}: asks for its own drawn card`);
    assert.strictEqual(i.sent.length, 2);
    assert.strictEqual(i.sent[1].components[0].components[0].data.url, `https://example.test${c.page.path}`);
  }
  assert.strictEqual(new Set(singles.map(c => c.page.key)).size, singles.length, 'no page has two commands');
  assert.throws(() => require('../modules/pageCommand').pageCommand({ name: 'x', description: 'y', page: 'nope' }), /unknown analytics page/);

  // ── the lab commands ──
  const lab = commands.filter(c => c.lab);
  assert.strictEqual(lab.length, 17, 'seventeen lab commands');
  for (const c of lab) {
    const j = c.data.toJSON(), req = (j.options ?? []).map(o => !!o.required);
    assert.deepStrictEqual(req, [...req].sort((a, b) => Number(b) - Number(a)), `${j.name}: required options come first`);
    assert.ok(c.page.own && c.page.group === 'lab', `${j.name}: its page is a lab page`);
  }
  assert.ok(!search('versus').some(r => r.value === 'versus') && !search('').some(r => r.value === 'dossier'), 'lab pages are not in the /analytics picker');
  const oi = (strings, ints) => { const i = interaction(null); i.options = { getString: k => strings[k] ?? null, getInteger: k => ints[k] ?? null, getFocused: () => '' }; return i; };
  const versusCmd = require('../commands/versus'), duoCmd = require('../commands/duo'), mvpCmd = require('../commands/mvpboard'), wxCmd = require('../commands/weatherpicks');
  let got = [];
  const ask = async (cmd, strings, ints = {}) => { got = []; await cmd.execute(oi(strings, ints), { fetchImage: async p => { got.push(p); return png; } }); return got; };
  assert.deepStrictEqual(await ask(versusCmd, { item: 'Anky', item2: 'Spino', type: 'dino' }), [{ kind: 'page', page: 'versus', type: 'dino', item: 'Anky', item2: 'Spino' }]);
  assert.deepStrictEqual(await ask(duoCmd, { dino: 'Raptor' }), [{ kind: 'page', page: 'duo', item: 'Raptor' }], '/duo sends the dinosaur as item');
  assert.deepStrictEqual(await ask(mvpCmd, { type: 'weapon' }, { days: 14 }), [{ kind: 'page', page: 'mvp-board', type: 'weapon', days: 14 }]);
  assert.deepStrictEqual(await ask(wxCmd, { weather: 'Hurricane' }), [{ kind: 'page', page: 'weather-picks', weather: 'Hurricane' }]);
  assert.strictEqual((await ask(require('../commands/newitems'), {})).length, 1);
  const whatifCmd = require('../commands/whatif');
  assert.deepStrictEqual(await ask(whatifCmd, { item: 'Anky' }, { points: -3 }), [{ kind: 'page', page: 'whatif', item: 'Anky', points: -3 }], '/whatif sends a negative number');
  assert.deepStrictEqual(await ask(require('../commands/counter'), { item: 'T-Rex' }), [{ kind: 'page', page: 'counter', item: 'T-Rex' }]);
  // a plain sentence from the site (an item that matches nothing) reaches the user
  const missing = oi({ item: 'Nope', item2: 'Anky' }, {});
  await versusCmd.execute(missing, { fetchImage: async () => { throw new SiteImageError('bad', { status: 400, userMessage: 'I could not find an item called "Nope".' }); } });
  assert.strictEqual(missing.sent[1], 'I could not find an item called "Nope".');

  // ── the signed request: no photo kind, a 502 keeps the generic sentence ──
  const NOW = Date.parse('2026-11-27T20:30:00Z');
  const u = new URL(buildUrl({ kind: 'page', page: 'forecast', item: 'Anky', weeks: 6 }, { secret: 's', now: NOW }));
  assert.strictEqual(u.searchParams.get('page'), 'forecast'); assert.strictEqual(u.searchParams.get('item'), 'Anky'); assert.strictEqual(u.searchParams.get('weeks'), '6');
  let n = 0;
  const reply502 = async () => { n++; return { ok: false, status: 502, json: async () => ({ error: 'Could not photograph that page.' }) }; };
  await assert.rejects(fetchImage({ kind: 'page', page: 'weekly' }, { secret: 's', now: NOW, retryDelayMs: 1, fetchImpl: reply502 }), e => /did not answer/.test(e.userMessage), 'the site\'s own sentence is not passed on');
  assert.strictEqual(n, 2, 'retried once');
  assert.deepStrictEqual(await fetchImage({ kind: 'page', page: 'weekly' }, { secret: 's', now: NOW, fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => png }) }), png);

  // ── /forecast and /rankflow pass their options on ──
  const optInteraction = (strings, ints) => { const i = interaction(null); i.options = { getString: k => strings[k] ?? null, getInteger: k => ints[k] ?? null, getFocused: () => '' }; return i; };
  const forecast = require('../commands/forecast'), rankflow = require('../commands/rankflow'), analyticsCmd = require('../commands/analytics');
  let asked2 = [];
  await forecast.execute(optInteraction({ item: 'Anky', type: 'dino' }, { weeks: 6 }), { fetchImage: async p => { asked2.push(p); return png; } });
  assert.deepStrictEqual(asked2, [{ kind: 'page', page: 'forecast', type: 'dino', item: 'Anky', weeks: 6 }], '/forecast sends item, type and weeks');
  asked2 = [];
  await forecast.execute(optInteraction({}, {}), { fetchImage: async p => { asked2.push(p); return png; } });
  assert.deepStrictEqual(asked2, [{ kind: 'page', page: 'forecast' }], '/forecast with nothing chosen sends no options');
  asked2 = [];
  await rankflow.execute(optInteraction({ type: 'weapon' }, { period: 14 }), { fetchImage: async p => { asked2.push(p); return png; } });
  assert.deepStrictEqual(asked2, [{ kind: 'page', page: 'rank-flow', type: 'weapon', days: 14 }], '/rankflow sends type and period as days');
  asked2 = [];
  await analyticsCmd.execute(optInteraction({ page: 'forecast', item: 'Spider' }, { weeks: 2 }), { fetchImage: async p => { asked2.push(p); return png; } });
  assert.deepStrictEqual(asked2, [{ kind: 'page', page: 'forecast', item: 'Spider', weeks: 2 }], '/analytics passes item and weeks to the page');
  assert.ok(forecast.data.toJSON().options.some(o => o.name === 'weeks' && o.choices.length === 6));

  console.log('analytics: ok');
})().catch(e => { console.error(e); process.exit(1); });
