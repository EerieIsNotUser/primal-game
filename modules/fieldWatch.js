// Notices anything new in a round payload.
//
// normalizeRound only reads the fields it knows and silently ignores the rest,
// so a marker the game adds (a new mode flag, say) could arrive for weeks
// without anyone knowing. This logs each new Round_* field, game mode and round result
// ONCE per boot. Best effort: it never throws and never touches the round.

const KNOWN_FIELDS = new Set([
  'Round_Result', 'Round_AverageLevel', 'Round_NumberOfPlayers', 'Round_Game_Mode',
  'Round_Map', 'Round_AtmosphereType', 'Round_DinoPlayerAverageLevel',
  'Round_NumPlayers_WithMedkits', 'Round_NumPlayers_WithToolkits', 'Round_NumPlayers_WithFuelcans',
  'Round_NumPlayers_WithDinoTrackers', 'Round_NumPlayers_WithMines', 'Round_NumPlayers_WithGamepassWeapons',
  'Round_DinosaursUsed', 'Round_VehiclesUsed', 'Round_WeaponsUsed',
  'Round_MVP_EquippedVehicle', 'Round_MVP_EquippedWeapon', 'Round_MVP_Damage',
  'Round_Players', 'Round_IsInfection',
]);
const MAX_SEEN = 100;

const clean = (v) => String(v).replace(/[^\w .:-]/g, '?').slice(0, 60);
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v);

function create({ log = console.log } = {}) {
  const seen = new Set();
  const once = (key, msg) => {
    if (seen.has(key) || seen.size >= MAX_SEEN) return;
    seen.add(key);
    log(`[field-watch] ${msg}`);
  };
  return function watch(reqBody) {
    try {
      const body = reqBody?.data ?? reqBody;
      if (!body || typeof body !== 'object' || Array.isArray(body)) return;
      const wrapped = body !== reqBody;
      for (const [k, v] of Object.entries(body)) {
        if (KNOWN_FIELDS.has(k) || (!wrapped && ['time', 'placeId', 'level'].includes(k))) continue;
        // Values are shown only for true/false, which cannot hold anything personal.
        once(`f:${clean(k)}`, `new field ${clean(k)} (${typeOf(v)}${typeof v === 'boolean' ? ` ${v}` : ''})`);
      }
      if (typeof body.Round_Game_Mode === 'string') once(`m:${clean(body.Round_Game_Mode)}`, `game mode "${clean(body.Round_Game_Mode)}"`);
      if (typeof body.Round_Result === 'string') once(`r:${clean(body.Round_Result)}`, `round result "${clean(body.Round_Result)}"`);
    } catch { /* never blocks a round */ }
  };
}

module.exports = { create, KNOWN_FIELDS };
