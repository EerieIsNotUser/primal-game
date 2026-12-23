require('dotenv').config();
const fs     = require('fs');
const path   = require('path');
const express = require('express');
const { Client, GatewayIntentBits, Collection, EmbedBuilder, AttachmentBuilder, Events, MessageFlags } = require('discord.js');
const { createClient } = require('@supabase/supabase-js');

// ── Supabase ─────────────────────────────────────────────────────────────────
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

// ── Discord client ──────────────────────────────────────────────────────────
// Guilds is enough for slash commands. Add more intents only when a feature
// actually needs them (e.g. GuildMembers for member-lookup commands) - fewer
// intents means PrimalGame stays out of Discord's privileged intent review.
const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

client.commands = new Collection();
const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter(f => f.endsWith('.js'));
const commandDataForRegistration = [];

for (const file of commandFiles) {
  const command = require(path.join(commandsPath, file));
  if (command.data && command.execute) {
    client.commands.set(command.data.name, command);
    commandDataForRegistration.push(command.data.toJSON());
  }
}

// ── Register slash commands with Discord ─────────────────────────────────
// Runs on every boot. Guild-scoped (instant updates) if DISCORD_GUILD_ID is
// set, otherwise global (takes up to an hour to propagate).
const { REST, Routes } = require('discord.js');
const rest = new REST().setToken(process.env.DISCORD_TOKEN?.trim());

async function registerCommands() {
  try {
    const route = process.env.DISCORD_GUILD_ID
      ? Routes.applicationGuildCommands(process.env.DISCORD_CLIENT_ID, process.env.DISCORD_GUILD_ID)
      : Routes.applicationCommands(process.env.DISCORD_CLIENT_ID);

    const data = await rest.put(route, { body: commandDataForRegistration });
    console.log(`Registered ${data.length} slash command(s)${process.env.DISCORD_GUILD_ID ? ' (guild-scoped)' : ' (global)'}.`);
  } catch (err) {
    console.error('Failed to register slash commands:', err);
  }
}

registerCommands();

client.once(Events.ClientReady, async () => {
  console.log(`PrimalGame logged in as ${client.user.tag}`);

  require('./modules/map-history-digest')(client, { supabase });
  require('./modules/tierlist-digest')(client, { supabase });
  require('./modules/matchupdata-digest')(client, { supabase });
  // Manual triggers available via module.exports.postDigest / postTierList / postMatchupData
  require('./modules/anomaly-alerts')(client, { supabase });
  require('./modules/balance-report')(client, { supabase });
  require('./modules/raw-data-digest')(client, { supabase });
  require('./modules/bot-logs')(client, { supabase });
  require('./modules/bot-status')(client, { supabase });
  require('./modules/bot-errors')(client, {
    supabase,
    // On a crash, give the ingest queues a moment to flush before exiting.
    // Rounds are journaled to disk anyway; player rows exist only in memory.
    beforeExit: () => Promise.all([roundQueue.shutdown(2500), playerQueue.shutdown(2500)]),
  });
  require('./modules/rollup')(client, { supabase });

  // Keep the website's picture service awake so the first /gamestats after a quiet spell is not slowed by a cold start.
  require('./modules/siteImage').startKeepWarm({ supabase });
});

client.on('interactionCreate', async interaction => {
  if (interaction.isAutocomplete()) {
    const command = client.commands.get(interaction.commandName);
    if (!command?.autocomplete) return;
    try {
      await command.autocomplete(interaction, { supabase });
    } catch (err) {
      console.error(`Error running autocomplete for /${interaction.commandName}:`, err);
    }
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  const command = client.commands.get(interaction.commandName);
  if (!command) return;

  // How long each command takes, from Discord sending it to the reply being finished, so a slow one shows up in the logs.
  const started = Date.now();
  const sinceDiscord = started - interaction.createdTimestamp;
  try {
    await command.execute(interaction, { supabase });
    console.log(`[cmd] /${interaction.commandName} ${Date.now() - interaction.createdTimestamp}ms total (${sinceDiscord}ms before the bot started, ${Date.now() - started}ms in the command)`);
  } catch (err) {
    console.error(`Error running /${interaction.commandName}:`, err);
    const content = 'Something went wrong running that command. Please try again in a moment.';
    // A deferred reply is still showing "thinking", so replace it rather than adding a second message.
    const send = interaction.deferred && !interaction.replied
      ? interaction.editReply({ content, embeds: [], files: [], components: [] })
      : interaction.replied
        ? interaction.followUp({ content, flags: MessageFlags.Ephemeral })
        : interaction.reply({ content, flags: MessageFlags.Ephemeral });
    await send.catch((e) => console.error(`[cmd] Could not tell the user /${interaction.commandName} failed:`, e.message));
  }
});

// Without an 'error' listener, Node ends the whole process when the Discord client
// raises an error (a dropped connection, a bad gateway packet). discord.js reconnects
// by itself, so log it and keep running.
client.on('error', (err) => console.error('[discord] Client error:', err?.message ?? err));
client.on('shardError', (err, shardId) => console.error(`[discord] Connection error on shard ${shardId}:`, err?.message ?? err));

client.login(process.env.DISCORD_TOKEN?.trim());

// ── Ingestion API ────────────────────────────────────────────────────────────
// Roblox (via KKG's script) will POST round-complete payloads here once the
// payload shape is finalized. For now this is just a health check + stub so
// the Express server has somewhere to live from day one.
const { signatureMatches } = require('./modules/githubSignature');
const app    = express();
app.disable('x-powered-by');

// ── GitHub push webhook (must be BEFORE express.json()) ───────────────────────
app.post('/github-webhook', express.raw({ type: '*/*' }), async (req, res) => {
  const sig    = req.headers['x-hub-signature-256'];
  const secret = process.env.GITHUB_WEBHOOK_SECRET;

  // When a secret is configured the signature is mandatory: a request that simply leaves the header off is refused,
  // not waved through. (With no secret configured nothing can be checked, as before.)
  if (secret && !signatureMatches(secret, sig, req.body)) {
    return res.status(401).json({ error: 'Invalid signature' });
  }

  // Express 4 does not catch a rejection from an async handler, so a bad body used to leave the connection hanging and raise an
  // unhandled rejection (which posts to the Discord error channel). Parse inside a guard and answer 400.
  let payload;
  try {
    payload = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString() : '');
  } catch {
    return res.status(400).json({ error: 'Body is not JSON' });
  }
  if (!payload || typeof payload !== 'object' || !payload.commits?.length || !Array.isArray(payload.commits)) return res.json({ ok: true });

  try {
    const branch   = String(payload.ref ?? '').replace('refs/heads/', '') || 'unknown';
    const pusher   = String(payload.pusher?.name ?? 'Unknown');
    const discord  = ({ 'EerieIsNotUser': 'EerieIsUser' })[pusher] ?? pusher;
    const repoName = String(payload.repository?.name ?? 'primal-game');

    const ch = client.channels.cache.get('1521953811428671568')
      ?? await client.channels.fetch('1521953811428671568').catch(() => null);
    if (!ch) return res.status(500).json({ error: 'Channel not found' });

    for (const commit of payload.commits) {
      const embed = new EmbedBuilder()
        .setColor(0x24292e)
        .setAuthor({
          name:    `${discord} pushed an update`,
          iconURL: `https://github.com/${pusher}.png`,
        })
        .setDescription(String(commit?.message ?? '').split('\n').filter(l => !/^\s*co-authored-by:/i.test(l)).join('\n').trim().slice(0, 4000) || '(no message)')
        .setThumbnail(client.user?.displayAvatarURL({ size: 256 }) ?? null)
        .addFields(
          { name: 'Branch',     value: branch,   inline: true },
          { name: 'Repository', value: repoName, inline: true },
        )
        .setFooter({ text: `Discord: @${discord}` })
        .setTimestamp(new Date(commit?.timestamp));

      await ch.send({ embeds: [embed] }).catch(err =>
        console.error('[github-webhook] Failed to post:', err.message)
      );
    }

    res.json({ ok: true });
  } catch (err) {
    // A payload that cannot be drawn as an embed (empty message, bad date, too long) must not become an unhandled rejection.
    console.error('[github-webhook] Could not handle payload:', err.message);
    if (!res.headersSent) res.status(400).json({ error: 'Payload could not be handled' });
  }
});

// Shared-secret check for the /api/* ingestion routes (constant-time compare, see modules/ingestAuth.js).
// Mounted before the body parser so a request without the key is refused before its body is read.
// (express.json() also unzips a gzip body, so the game can send `Compress = Enum.HttpCompression.Gzip` with no change here.)
const { requireIngestKey } = require('./modules/ingestAuth');
app.use('/api', requireIngestKey); // covers every /api route, so routes don't repeat it

app.use(express.json());

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'primalgame' });
});

const { checkAndPostLuaError } = require('./modules/lua-errors');
const SUMMARY_CHANNEL_ID   = '1515751286312669354';
const SUMMARY_BATCH_SIZE   = 100;
const INGESTION_ERROR_CH   = '1515751607608803359';
const OWNER_ID             = '1289766186170581120';

async function postIngestionError(msg) {
  try {
    const ch = client.channels.cache.get(INGESTION_ERROR_CH)
      ?? await client.channels.fetch(INGESTION_ERROR_CH).catch(() => null);
    if (ch) await ch.send(`<@${OWNER_ID}> ⚠️ Ingestion error: ${msg}`);
  } catch (err) {
    console.error('[ingestion-errors] Failed to post error:', err.message);
  }
}

async function postBatchSummary(rows) {
  try {
    const dinoWins     = rows.filter(r => r.round_result === 'DinoWin').length;
    const survivorWins = rows.filter(r => r.round_result === 'SurvivorWin').length;
    const dinoWinPct   = Math.round((dinoWins / rows.length) * 100);

    const mapCounts     = new Map();
    const weaponCounts  = new Map();
    const vehicleCounts = new Map();
    const dinoCounts    = new Map();

    for (const r of rows) {
      if (r.map) mapCounts.set(r.map, (mapCounts.get(r.map) || 0) + 1);
      if (r.mvp_equipped_weapon)  weaponCounts.set(r.mvp_equipped_weapon,  (weaponCounts.get(r.mvp_equipped_weapon)  || 0) + 1);
      if (r.mvp_equipped_vehicle) vehicleCounts.set(r.mvp_equipped_vehicle, (vehicleCounts.get(r.mvp_equipped_vehicle) || 0) + 1);
      if (r.dinosaurs_used) {
        const dinos = Array.isArray(r.dinosaurs_used) ? r.dinosaurs_used : [r.dinosaurs_used];
        for (const d of dinos) dinoCounts.set(d, (dinoCounts.get(d) || 0) + 1);
      }
    }

    const topMap     = [...mapCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const topWeapon  = [...weaponCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const topVehicle = [...vehicleCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const topDino    = [...dinoCounts.entries()].sort((a, b) => b[1] - a[1])[0];

    const firstRound = new Date(rows[0].played_at);
    const lastRound  = new Date(rows[rows.length - 1].played_at);
    const dateRange  = `${firstRound.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' })} – ${lastRound.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' })}`;

    // ── Stat card ─────────────────────────────────────────────────────────
    const { buildStatCard } = require('./modules/chart');

    const winColorHex = dinoWinPct >= 60 ? '#ED4245' : (100 - dinoWinPct) >= 60 ? '#57F287' : '#FEE75C';

    const cardBuffer = await buildStatCard({
      title:    `${SUMMARY_BATCH_SIZE} Rounds Logged`,
      subtitle: `Primal Pursuit · ${dateRange}`,
      stats: [
        { label: 'Total Rounds',  value: rows.length.toLocaleString(),  color: '#5865F2' },
        { label: 'Dino Win',      value: `${dinoWinPct}%`,              color: '#ED4245' },
        { label: 'Survivor Win',  value: `${100 - dinoWinPct}%`,        color: '#57F287' },
      ],
      lookback: dateRange,
      panels: [
        { title: 'Top Map',         lines: [topMap     ? `${topMap[0]} (${topMap[1]}x)`         : '—'] },
        { title: 'Top MVP Weapon',  lines: [topWeapon  ? `${topWeapon[0]} (${topWeapon[1]}x)`   : '—'] },
        { title: 'Top MVP Vehicle', lines: [topVehicle ? `${topVehicle[0]} (${topVehicle[1]}x)` : '—'] },
        { title: 'Top Dino Used',   lines: [topDino    ? `${topDino[0]} (${topDino[1]}x)`       : '—'] },
      ],
      note: winColorHex === '#ED4245'
        ? `Dinos are winning ${dinoWinPct}% of rounds this batch — significantly above average.`
        : winColorHex === '#57F287'
        ? `Survivors are winning ${100 - dinoWinPct}% of rounds this batch — significantly above average.`
        : '',
    });

    // ── Raw data attachment ───────────────────────────────────────────────
    const COLS = [
      { key: 'played_at',            label: 'Played At',   width: 20 },
      { key: 'map',                  label: 'Map',         width: 14 },
      { key: 'round_result',         label: 'Result',      width: 14 },
      { key: 'game_mode',            label: 'Mode',        width: 16 },
      { key: 'mvp_equipped_weapon',  label: 'MVP Weapon',  width: 18 },
      { key: 'mvp_equipped_vehicle', label: 'MVP Vehicle', width: 16 },
      { key: 'mvp_damage',           label: 'MVP Dmg',     width: 9  },
      { key: 'number_of_players',    label: 'Players',     width: 8  },
    ];
    const fmt = (v, w) => { let s = v == null ? '-' : String(v); if (s.length > w) s = s.slice(0, w - 1) + '…'; return s.padEnd(w); };
    const header    = COLS.map(c => fmt(c.label, c.width)).join(' | ');
    const separator = COLS.map(c => '-'.repeat(c.width)).join('-+-');
    const lines     = rows.map(r => COLS.map(c => {
      const v = c.key === 'played_at' ? new Date(r[c.key]).toISOString().replace('T', ' ').slice(0, 19) : r[c.key];
      return fmt(v, c.width);
    }).join(' | '));
    const table      = [header, separator, ...lines].join('\n');
    const attachment = new AttachmentBuilder(Buffer.from(table, 'utf8'), { name: `rounds-batch-${Date.now()}.txt` });
    const cardAttachment = new AttachmentBuilder(cardBuffer, { name: 'batch-summary.png' });

    const ch = client.channels.cache.get(SUMMARY_CHANNEL_ID)
      ?? await client.channels.fetch(SUMMARY_CHANNEL_ID).catch(() => null);
    if (ch) await ch.send({ files: [cardAttachment, attachment] });

    console.log(`[round-complete] ${SUMMARY_BATCH_SIZE}-round batch summary posted.`);

    // ── Win-rate channel — one stat card per map ──────────────────────────
    await postWinRateUpdate(rows);
  } catch (err) {
    console.error('[round-complete] Summary post failed:', err.message);
  }
}

const WIN_RATE_CHANNEL_ID = '1515750371157606400';
const ALL_MAPS            = ['Jungle', 'Canyon', 'Cavern', 'Primal Park'];

async function postWinRateUpdate(rows) {
  try {
    const { buildWinRateDashboard } = require('./modules/chart');

    const winRateCh = client.channels.cache.get(WIN_RATE_CHANNEL_ID)
      ?? await client.channels.fetch(WIN_RATE_CHANNEL_ID).catch(() => null);
    if (!winRateCh) return;

    const firstRound = new Date(rows[0].played_at);
    const lastRound  = new Date(rows[rows.length - 1].played_at);
    const dateRange  = `${firstRound.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' })} – ${lastRound.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' })}`;

    const totalDinoWins     = rows.filter(r => r.round_result === 'DinoWin').length;
    const totalDinoWinPct   = Math.round((totalDinoWins / rows.length) * 100);

    const mapData = ALL_MAPS.map(name => {
      const mapRows     = rows.filter(r => r.map === name);
      const dinoWins    = mapRows.filter(r => r.round_result === 'DinoWin').length;
      const survivorWins = mapRows.length - dinoWins;
      return { name, rounds: mapRows.length, dinoWins, survivorWins };
    });

    const dashboardBuffer = await buildWinRateDashboard({
      title:    'Win Rate by Map',
      subtitle: `Primal Pursuit · ${SUMMARY_BATCH_SIZE}-Round Batch · ${dateRange}`,
      stats: [
        { label: 'Total Rounds',   value: rows.length.toLocaleString(),   color: '#5865F2' },
        { label: 'Overall Dino',   value: `${totalDinoWinPct}%`,          color: '#ED4245' },
        { label: 'Overall Surv.',  value: `${100 - totalDinoWinPct}%`,    color: '#57F287' },
      ],
      lookback: dateRange,
      maps:     mapData,
    });

    await winRateCh.send({
      files: [new AttachmentBuilder(dashboardBuffer, { name: 'winrate-dashboard.png' })],
    }).catch(err => console.error('[win-rate] Failed to post dashboard:', err.message));

    console.log('[win-rate] Posted win-rate dashboard.');
  } catch (err) {
    console.error('[win-rate] Post failed:', err.message);
  }
}

async function checkAndPostSummary() {
  try {
    const { data: stateRow, error: stateErr } = await supabase
      .from('primalgame_state')
      .select('value')
      .eq('key', 'last_summary_at')
      .maybeSingle();
    // Without the saved position the summary would start again from the oldest round, so wait for the next check.
    if (stateErr) { console.error('[round-complete] Could not read the summary position:', stateErr.message); return; }

    const lastSummaryAt = stateRow?.value ?? '1970-01-01T00:00:00Z';

    // One query: fetch up to a batch and post only when a full batch is there.
    const { data: rows, error: rowsErr } = await supabase
      .from('round_logs')
      .select('*')
      .gt('played_at', lastSummaryAt)
      .neq('place_id', '100026158235338')
      .order('played_at', { ascending: true })
      .limit(SUMMARY_BATCH_SIZE);
    if (rowsErr) { console.error('[round-complete] Could not read rounds for the summary:', rowsErr.message); return; }
    if (!rows || rows.length < SUMMARY_BATCH_SIZE) return;

    // Save the new position first: if saving fails, skip the post rather than post the same rounds again.
    const { error: saveErr } = await supabase
      .from('primalgame_state')
      .upsert({ key: 'last_summary_at', value: rows[rows.length - 1].played_at });
    if (saveErr) { console.error('[round-complete] Could not save the summary position, not posting:', saveErr.message); return; }

    await postBatchSummary(rows);
  } catch (err) {
    console.error('[round-complete] Summary check failed:', err.message);
  }
}

let summaryCheckTimer = null;
function debouncedSummaryCheck() {
  if (summaryCheckTimer) return;
  summaryCheckTimer = setTimeout(async () => {
    summaryCheckTimer = null;
    await checkAndPostSummary().catch(err =>
      console.error('[round-complete] Summary check error:', err.message)
    );
  }, 30_000);
}

async function postIngestionNotice(msg) {
  try {
    const ch = client.channels.cache.get(INGESTION_ERROR_CH)
      ?? await client.channels.fetch(INGESTION_ERROR_CH).catch(() => null);
    if (ch) await ch.send(`✅ ${msg}`);
  } catch (err) {
    console.error('[ingestion-errors] Failed to post notice:', err.message);
  }
}

// Rounds go through a durable queue (see modules/roundQueue.js). Set ROUND_QUEUE_DIR
// to a mounted volume if the backlog journal should survive a fresh container.
const roundQueue = require('./modules/roundQueue').create({
  supabase,
  dir:       process.env.ROUND_QUEUE_DIR || path.join(__dirname, 'data'),
  onAlert:   (msg) => postIngestionError(msg),
  onNotice:  (msg) => postIngestionNotice(msg),
  onSuccess: () => { require('./modules/bot-status').recordSuccess(); debouncedSummaryCheck(); },
  onError:   (msg) => require('./modules/bot-status').recordError(msg),
});
let lastRefusalAlertAt = 0;

const { asyncRoute, httpErrorHandler } = require('./modules/httpErrors');
const { normalizeRound } = require('./modules/roundPayload');
let lastInvalidRoundAlertAt = 0;

const watchFields = require('./modules/fieldWatch').create();
app.post('/api/round-complete', asyncRoute(async (req, res) => {
  // Validate everything before anything is queued: a bad payload is a bounded 400, never a half-written round.
  const parsed = normalizeRound(req.body);
  if (!parsed.ok) {
    const errMsg = `Invalid round payload — ${parsed.issues.join('; ')}`;
    console.error('[round-complete]', errMsg, '| body started:', JSON.stringify(req.body)?.slice(0, 300));
    require('./modules/bot-status').recordError(errMsg);
    // At most one Discord alert per 10 minutes so a loop on the game side cannot flood the channel.
    if (Date.now() - lastInvalidRoundAlertAt > 10 * 60_000) {
      lastInvalidRoundAlertAt = Date.now();
      postIngestionError(errMsg);
    }
    return res.status(400).json({ error: 'Invalid round payload', issues: parsed.issues });
  }
  const { roundRow, playerRows } = parsed;
  watchFields(req.body); // logs any field, mode or result not seen before
  if (parsed.skippedPlayers) console.log(`[round-complete] Skipped ${parsed.skippedPlayers} unusable player entr${parsed.skippedPlayers === 1 ? 'y' : 'ies'}.`);

  // Analyse payload for Lua-side scripting issues (best effort; never blocks the round)
  try {
    checkAndPostLuaError(client, req.body, req.body.data ?? req.body);
  } catch (err) {
    console.error('[round-complete] Lua check failed:', err.message);
  }

  // Hand the round to the durable queue. It is journaled to disk before we answer,
  // written to Supabase one round at a time, and retried until it lands, so a busy
  // database delays a round instead of losing it. See modules/roundQueue.js.
  const queued = roundQueue.enqueue(roundRow, playerRows);
  if (!queued.ok) {
    const errMsg = `Round not accepted — ${queued.reason}`;
    console.error('[round-complete]', errMsg);
    require('./modules/bot-status').recordError(errMsg);
    if (Date.now() - lastRefusalAlertAt > 10 * 60_000) {
      lastRefusalAlertAt = Date.now();
      postIngestionError(`${errMsg}. Rounds are being refused until the backlog clears.`);
    }
    res.set('Retry-After', '30');
    return res.status(503).json({ error: queued.reason });
  }

  res.json({ received: true, queued: true });
}));

// ── Player data ─────────────────────────────────────────────────────────────
// Per-player events the game sends as their own payload (e.g. a player leaving,
// with their play time). Separate from round data on purpose. Same ingest key as
// /api/round-complete. Accepted shapes and field names: PLAYER_DATA.md.
const { normalizePayload } = require('./modules/playerData');
const playerQueue = require('./modules/playerDataQueue').create({
  supabase,
  onAlert:  (msg) => postIngestionError(msg),
  onNotice: (msg) => postIngestionNotice(msg),
});
let lastPlayerDataAlertAt = 0;

app.post('/api/player-data', (req, res) => {
  const { rows, rejected, error } = normalizePayload(req.body);

  if (error || rows.length === 0) {
    const reason = error ?? `no usable players (${rejected.slice(0, 3).map(r => `#${r.index}: ${r.reason}`).join('; ')})`;
    console.error('[player-data]', reason);
    // Bad payloads are the sender's to fix; ping at most every 10 minutes so a loop on the game side cannot flood the channel.
    if (Date.now() - lastPlayerDataAlertAt > 10 * 60_000) {
      lastPlayerDataAlertAt = Date.now();
      postIngestionError(`player_data payload refused — ${reason}. Body started: ${JSON.stringify(req.body).slice(0, 300)}`);
    }
    return res.status(400).json({ error: reason, rejected: rejected.slice(0, 10) });
  }

  const queued = playerQueue.enqueue(rows);
  if (!queued.ok) {
    console.error('[player-data] Not accepted —', queued.reason);
    res.set('Retry-After', '30');
    return res.status(503).json({ error: queued.reason });
  }

  // Partly usable payloads are accepted; the rejected entries are listed so the sender can see them.
  res.json({ received: true, accepted: rows.length, rejected: rejected.length, ...(rejected.length ? { rejectedEntries: rejected.slice(0, 10) } : {}) });
});

// Last in the chain: body-parser errors and rejected async handlers become short JSON answers.
app.use(httpErrorHandler);

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`PrimalGame ingestion API listening on port ${port}`);
});

// On deploy, stop taking rounds and give the one in flight a moment to finish.
// Anything still queued is already in the journal and is picked up on next start.
process.on('SIGTERM', async () => {
  const [{ pending }, playerPending] = await Promise.all([roundQueue.shutdown(2500), playerQueue.shutdown(2500)]);
  console.log(`[round-queue] Shutting down with ${pending} round(s) still queued.`);
  if (playerPending.pending) console.log(`[player-data] Shutting down with ${playerPending.pending} row(s) still queued.`);
  process.exit(0);
});