'use strict';
// The analytics pages /analytics can post as a picture, and the search behind its page picker.
// This is a copy of the website's lib/botImage/pages.js (key, label, path, group): change both together. A test checks the shape here;
// a key the site does not know is answered with a 400 and a plain message, so a stale copy never posts the wrong page.

const GROUPS = [
  ['balance', 'Balance'],
  ['roster', 'Roster views'],
  ['shifts', 'Before and after'],
  ['evidence', 'Evidence and stability'],
  ['maps', 'Maps and world'],
  ['items', 'Items and loadouts'],
  ['game', 'Game and players'],
  ['tools', 'Tools'],
  ['lab', 'Lab'],
];

// Pages that have a drawn card (website lib/botImage/pagecards): they are posted as kind "page"; the others are still photographed.
// Copy of the website's DRAWN_KEYS in lib/botImage/pages.js: change both together (a test compares them).
const DRAWN = new Set(['glance', 'weekly', 'anomalies', 'records', 'calendar', 'rank-race', 'round-tape', 'roster', 'balance-bands', 'pick-map', 'roster-wall', 'sample-ladder', 'rank-odds', 'change-points', 'stability', 'confidence', 'daily-range', 'period-compare', 'pick-vs-win', 'meta-diversity', 'move-together', 'patch-slope', 'beeswarm', 'stripes', 'meta-horizon', 'meta-health', 'watchlist', 'weather', 'map-jungle', 'map-canyon', 'map-cavern', 'map-park', 'item-twins', 'clusters', 'skill-gap', 'gap-response', 'round-check', 'data-health', 'data-atlas', 'discovery', 'loadouts', 'squad', 'damage', 'equipment', 'kit-trends', 'forecast', 'rank-flow', 'versus', 'dossier', 'specialists', 'skill-curve', 'weather-picks', 'item-clock', 'level-grid', 'mvp-board', 'duo', 'new-items', 'spotlight', 'patch-impact', 'mode-gap', 'counter', 'buildcheck', 'upsets', 'whatif']);

const PAGES = [
  { key: 'glance', label: 'At a glance', path: '/dashboard/simple', group: 'balance' },
  { key: 'tierlist', label: 'Tier list', path: '/dashboard/tierlist', group: 'balance' },
  { key: 'winrate', label: 'Win rate', path: '/dashboard/winrate', group: 'balance' },
  { key: 'watchlist', label: 'Balance watchlist', path: '/dashboard/watchlist', group: 'balance' },
  { key: 'anomalies', label: 'Anomaly flags', path: '/dashboard/anomalies', group: 'balance' },
  { key: 'meta-horizon', label: 'Meta horizon', path: '/dashboard/meta-horizon', group: 'balance' },
  { key: 'meta-health', label: 'Meta health', path: '/dashboard/meta-health', group: 'balance' },
  { key: 'meta-diversity', label: 'Meta diversity', path: '/dashboard/meta-diversity', group: 'balance' },
  { key: 'move-together', label: 'Move together', path: '/dashboard/move-together', group: 'balance' },
  { key: 'weekly', label: 'Weekly report', path: '/dashboard/weekly', group: 'balance' },
  { key: 'rank-race', label: 'Rank race', path: '/dashboard/rank-race', group: 'balance' },
  { key: 'rank-flow', label: 'Rank flow', path: '/dashboard/rank-flow', group: 'balance' },
  { key: 'forecast', label: 'Forecast', path: '/dashboard/forecast', group: 'balance' },
  { key: 'patch-log', label: 'Patch log', path: '/dashboard/patch-log', group: 'balance' },
  { key: 'roster', label: 'Roster table', path: '/dashboard/roster', group: 'roster' },
  { key: 'balance-bands', label: 'Balance bands', path: '/dashboard/balance-bands', group: 'roster' },
  { key: 'pick-map', label: 'Pick map', path: '/dashboard/pick-map', group: 'roster' },
  { key: 'roster-wall', label: 'Roster wall', path: '/dashboard/roster-wall', group: 'roster' },
  { key: 'stripes', label: 'Stripes', path: '/dashboard/stripes', group: 'roster' },
  { key: 'clusters', label: 'Roster clusters', path: '/dashboard/clusters', group: 'roster' },
  { key: 'sample-ladder', label: 'Sample-size ladder', path: '/dashboard/sample-ladder', group: 'roster' },
  { key: 'discovery', label: 'Discovery', path: '/dashboard/discovery', group: 'shifts' },
  { key: 'patch-slope', label: 'Patch slope', path: '/dashboard/patch-slope', group: 'shifts' },
  { key: 'beeswarm', label: 'Daily swarm', path: '/dashboard/beeswarm', group: 'shifts' },
  { key: 'confidence', label: 'Confidence ranges', path: '/dashboard/confidence', group: 'evidence' },
  { key: 'period-compare', label: 'Period compare', path: '/dashboard/period-compare', group: 'evidence' },
  { key: 'stability', label: 'Stability monitor', path: '/dashboard/stability', group: 'evidence' },
  { key: 'daily-range', label: 'Daily range', path: '/dashboard/daily-range', group: 'evidence' },
  { key: 'pick-vs-win', label: 'Pick vs win', path: '/dashboard/pick-vs-win', group: 'evidence' },
  { key: 'rank-odds', label: 'Rank odds', path: '/dashboard/rank-odds', group: 'evidence' },
  { key: 'change-points', label: 'Change points', path: '/dashboard/change-points', group: 'evidence' },
  { key: 'maps', label: 'Maps and voting', path: '/dashboard/maps', group: 'maps' },
  { key: 'weather', label: 'Weather', path: '/dashboard/weather', group: 'maps' },
  { key: 'peak-times', label: 'Peak times', path: '/dashboard/peak-times', group: 'maps' },
  { key: 'calendar', label: 'Calendar', path: '/dashboard/calendar', group: 'maps' },
  { key: 'map-jungle', label: 'Jungle', path: '/dashboard/map/jungle', group: 'maps' },
  { key: 'map-canyon', label: 'Canyon', path: '/dashboard/map/canyon', group: 'maps' },
  { key: 'map-cavern', label: 'Cavern', path: '/dashboard/map/cavern', group: 'maps' },
  { key: 'map-park', label: 'Primal Park', path: '/dashboard/map/park', group: 'maps' },
  { key: 'matchups', label: 'Matchup data', path: '/dashboard/matchups', group: 'items' },
  { key: 'item-twins', label: 'Item twins', path: '/dashboard/item-twins', group: 'items' },
  { key: 'loadouts', label: 'Loadout synergy', path: '/dashboard/loadouts', group: 'items' },
  { key: 'double-trouble', label: 'Double Trouble lab', path: '/dashboard/double-trouble', group: 'items' },
  { key: 'squad', label: 'Squad makeup', path: '/dashboard/squad', group: 'items' },
  { key: 'damage', label: 'Damage ridgelines', path: '/dashboard/damage', group: 'items' },
  { key: 'equipment', label: 'Equipment and gamepasses', path: '/dashboard/equipment', group: 'items' },
  { key: 'kit-trends', label: 'Kit trends', path: '/dashboard/kit-trends', group: 'items' },
  { key: 'gamestats', label: 'Game stats', path: '/dashboard/gamestats', group: 'game' },
  { key: 'lobby', label: 'Lobby and dino skill', path: '/dashboard/lobby', group: 'game' },
  { key: 'pro-vs-public', label: 'Pro vs public', path: '/dashboard/pro-vs-public', group: 'game' },
  { key: 'round-tape', label: 'Round tape', path: '/dashboard/round-tape', group: 'game' },
  { key: 'records', label: 'Records and streaks', path: '/dashboard/records', group: 'game' },
  { key: 'level-ladder', label: 'Level ladder', path: '/dashboard/level-ladder', group: 'game' },
  { key: 'skill-gap', label: 'Skill gap', path: '/dashboard/skill-gap', group: 'game' },
  { key: 'gap-response', label: 'Gap response', path: '/dashboard/gap-response', group: 'game' },
  { key: 'round-check', label: 'Round check', path: '/dashboard/round-check', group: 'tools' },
  { key: 'data-health', label: 'Data health', path: '/dashboard/data-health', group: 'tools' },
  { key: 'data-atlas', label: 'Data atlas', path: '/dashboard/data-atlas', group: 'tools' },
  { key: 'versus', label: 'Versus', path: '/dashboard/compare', group: 'lab', own: true },
  { key: 'dossier', label: 'Item dossier', path: '/dashboard/item', group: 'lab', own: true },
  { key: 'specialists', label: 'Map specialists', path: '/dashboard/maps', group: 'lab', own: true },
  { key: 'skill-curve', label: 'Skill curve', path: '/dashboard/lobby', group: 'lab', own: true },
  { key: 'weather-picks', label: 'Weather picks', path: '/dashboard/weather', group: 'lab', own: true },
  { key: 'item-clock', label: 'Item clock', path: '/dashboard/item-timing', group: 'lab', own: true },
  { key: 'level-grid', label: 'Level grid', path: '/dashboard/level-ladder', group: 'lab', own: true },
  { key: 'mvp-board', label: 'MVP board', path: '/dashboard/equipment', group: 'lab', own: true },
  { key: 'duo', label: 'Duo partners', path: '/dashboard/double-trouble', group: 'lab', own: true },
  { key: 'new-items', label: 'New items', path: '/dashboard/whats-new', group: 'lab', own: true },
  { key: 'spotlight', label: 'Spotlight', path: '/dashboard/pick-win-path', group: 'lab', own: true },
  { key: 'patch-impact', label: 'Patch impact', path: '/dashboard/patch-log', group: 'lab', own: true },
  { key: 'mode-gap', label: 'Mode gap', path: '/dashboard/double-trouble', group: 'lab', own: true },
  { key: 'counter', label: 'Counters', path: '/dashboard/matchups', group: 'lab', own: true },
  { key: 'buildcheck', label: 'Build check', path: '/dashboard/loadouts', group: 'lab', own: true },
  { key: 'upsets', label: 'Upsets', path: '/dashboard/matchups', group: 'lab', own: true },
  { key: 'whatif', label: 'What if', path: '/dashboard/forecast', group: 'lab', own: true },
];

const GROUP_NAME = new Map(GROUPS);
const BY_KEY = new Map(PAGES.map(p => [p.key, p]));
const find = key => BY_KEY.get(String(key ?? '')) ?? null;

// Discord shows at most 25 choices and each name may be up to 100 characters. An empty search lists the first 25; otherwise pages
// whose label, key or group start a word of the search come first, then the rest that contain it.
function search(query, limit = 25) {
  const q = String(query ?? '').trim().toLowerCase();
  const row = p => ({ name: `${p.label} (${GROUP_NAME.get(p.group)})`.slice(0, 100), value: p.key });
  const listed = PAGES.filter(p => !p.own);   // lab pages have their own commands and need their own options
  if (!q) return listed.slice(0, limit).map(row);
  const hay = p => `${p.label} ${p.key.replace(/-/g, ' ')} ${GROUP_NAME.get(p.group)}`.toLowerCase();
  const words = s => s.split(/[^a-z0-9]+/).filter(Boolean);
  const starts = [], inside = [];
  for (const p of listed) {
    const h = hay(p);
    if (!h.includes(q)) continue;
    (words(h).some(w => w.startsWith(q)) || h.startsWith(q) ? starts : inside).push(p);
  }
  return [...starts, ...inside].slice(0, limit).map(row);
}

// Pages the bot already draws through its own commands (/tierlist, /mapchart, /peaktimes ...): they post those pictures with the same default
// period, so every page of the site comes back as one of the bot's cards and none is a photograph.
const ALIAS = {
  tierlist: { kinds: ['tiers_dino', 'tiers_weapon', 'tiers_vehicle'], range: '7d' },
  winrate: { kinds: ['leaders'], range: '7d' },
  gamestats: { kinds: ['overview', 'popular'], range: '30d' },
  maps: { kinds: ['maps'], range: '30d' },
  'peak-times': { kinds: ['peak'], range: '30d' },
  matchups: { kinds: ['matchups'], range: '7d' },
  'level-ladder': { kinds: ['ladder'], range: '30d' },
  lobby: { kinds: ['lobbies'], range: '30d' },
  'pro-vs-public': { kinds: ['lobbies'], range: '30d' },
  'double-trouble': { kinds: ['modes'], range: '30d' },
  'patch-log': { kinds: ['patchcompare'], range: '30d' },
};
const isAlias = key => Object.prototype.hasOwnProperty.call(ALIAS, key);
const isDrawn = key => DRAWN.has(key) || isAlias(key);

module.exports = { PAGES, GROUPS, GROUP_NAME, DRAWN, ALIAS, isAlias, isDrawn, find, search };
