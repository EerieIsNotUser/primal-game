// Infection rounds are labelled correctly, and unknown payload fields are noticed.
// Run: node tests/infection.test.js
const assert = require('assert');
const { normalizeRound } = require('../modules/roundPayload');
const { create } = require('../modules/fieldWatch');

const base = (o) => ({ Round_Map: 'Jungle', Round_Result: 'DinoWin', Round_Game_Mode: 'Normal', ...o });
const row = (o) => { const r = normalizeRound(base(o)); assert.ok(r.ok, JSON.stringify(r.issues)); return r.roundRow; };
let n = 0;
const test = (name, fn) => { try { fn(); n++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n', e); process.exitCode = 1; } };

test('mode "Infection" in any casing is stored as Infection', () => {
  for (const m of ['Infection', 'infection', ' INFECTION ']) assert.strictEqual(row({ Round_Game_Mode: m }).game_mode, 'Infection');
});
test('Round_IsInfection = true wins over the mode; anything else does not count', () => {
  assert.strictEqual(row({ Round_IsInfection: true }).game_mode, 'Infection');
  for (const v of [false, null, 'true', 1]) assert.strictEqual(row({ Round_IsInfection: v }).game_mode, 'Normal');
});
test('Infection keeps dino wins and turns HumanSurvive into a survivor win', () => {
  assert.strictEqual(row({ Round_IsInfection: true }).round_result, 'DinoWin');
  assert.strictEqual(row({ Round_IsInfection: true, Round_Result: 'HumanSurvive' }).round_result, 'SurvivorWin');
});
test('other modes are unchanged, including an unlabelled HumanSurvive', () => {
  const r = row({ Round_Result: 'HumanSurvive' });
  assert.deepStrictEqual([r.game_mode, r.round_result], ['Normal', 'HumanSurvive']);
  assert.strictEqual(row({ Round_Game_Mode: 'Double Trouble' }).game_mode, 'Double Trouble');
  assert.strictEqual(row({ Round_Game_Mode: undefined }).game_mode, null);
});
test('a mode that is not text is still rejected', () => {
  assert.strictEqual(normalizeRound(base({ Round_Game_Mode: {} })).ok, false);
});
test('field watch logs each new thing once, flat or wrapped, without text values', () => {
  const out = []; const w = create({ log: (m) => out.push(m) });
  const body = base({ Round_Infected: true, Round_Secret: 'someone' });
  w({ level: 'RoundResult', placeId: 1, time: 1, data: body }); w(body); w({ ...body, time: 1, placeId: 1 });
  assert.strictEqual(out.length, 4, out.join('\n'));
  assert.ok(out.some((m) => m.includes('Round_Infected (boolean true)')));
  assert.ok(!out.join().includes('someone'));
});
test('field watch never throws and is bounded', () => {
  const out = []; const w = create({ log: (m) => out.push(m) });
  for (const b of [null, undefined, 5, 'x', [], { data: null }, { data: 'x' }]) w(b);
  for (let i = 0; i < 500; i++) w({ ['f' + i]: 1 });
  assert.strictEqual(out.length, 100);
});
console.log(`${n} infection tests passed`);
