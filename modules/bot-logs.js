// ─── Bot Logs ─────────────────────────────────────────────────────────────────
// Copies console.log and console.error lines and, once an hour, posts them to
// #bot-logs as a plain message with the lines attached as a .txt file.
// Railway logs are unchanged; this mirrors them to Discord.
//
// Why a file and not an embed: an embed field holds 1,024 characters, so the
// old embed was refused every hour and the lines were lost. A file holds the
// whole hour. Lines are cleared only after Discord accepts the post, so a
// failed post is retried with the next one instead of being dropped.

const { AttachmentBuilder } = require('discord.js');

const LOGS_CHANNEL_ID  = '1521953749139062926';
const POST_INTERVAL_MS = 60 * 60 * 1000;
const TIME_ZONE        = 'America/New_York';
const MAX_LINES        = 5000;   // per kind, so a noisy hour can't grow memory without limit
const MAX_LINE_CHARS   = 2000;

// Terms kept out of the Discord copy
const SUPPRESS = ['claude', 'anthropic'];
const shouldSuppress = (msg) => { const lower = msg.toLowerCase(); return SUPPRESS.some(t => lower.includes(t)); };

function createBuffer() { return { info: [], error: [], droppedInfo: 0, droppedError: 0, since: new Date() }; }
let buffer = createBuffer();

function timestamp(d = new Date()) {
  return d.toLocaleTimeString('en-US', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function push(kind, args) {
  const msg = args.map(a => (a instanceof Error ? (a.stack ?? a.message) : String(a))).join(' ').slice(0, MAX_LINE_CHARS);
  if (shouldSuppress(msg)) return;
  const list = buffer[kind];
  if (list.length >= MAX_LINES) { if (kind === 'info') buffer.droppedInfo++; else buffer.droppedError++; return; }
  list.push(`[${timestamp()}] ${msg}`);
}

function interceptConsole() {
  const origLog   = console.log.bind(console);
  const origError = console.error.bind(console);
  console.log   = (...args) => { origLog(...args);   push('info', args); };
  console.error = (...args) => { origError(...args); push('error', args); };
}

// Pure: turns a buffer into the message to post. Exported for tests.
function buildLogPost(buf, now = new Date()) {
  const fmtDay  = (d) => d.toLocaleDateString('en-US', { timeZone: TIME_ZONE, month: 'short', day: 'numeric' });
  const fmtTime = (d) => d.toLocaleTimeString('en-US', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false });
  const errors = buf.error.length + buf.droppedError;
  const info   = buf.info.length + buf.droppedInfo;
  const summary = `Bot logs, ${fmtDay(buf.since)} ${fmtTime(buf.since)} to ${fmtTime(now)} ET: ` +
    `${info.toLocaleString('en-US')} info line${info === 1 ? '' : 's'}, ${errors.toLocaleString('en-US')} error${errors === 1 ? '' : 's'}.`;

  if (info === 0 && errors === 0) return { content: `${summary} Nothing was logged.` };

  const sections = [];
  if (buf.error.length || buf.droppedError) {
    sections.push(`ERRORS (${errors})`, ...buf.error);
    if (buf.droppedError) sections.push(`(${buf.droppedError} more error lines not kept)`);
    sections.push('');
  }
  sections.push(`INFO (${info})`, ...buf.info);
  if (buf.droppedInfo) sections.push(`(${buf.droppedInfo} more info lines not kept)`);

  const stamp = now.toISOString().slice(0, 13).replace('T', '-');
  const file  = new AttachmentBuilder(Buffer.from(sections.join('\n'), 'utf8'), { name: `bot-logs-${stamp}.txt` });
  return { content: summary, files: [file] };
}

async function postLogs(client) {
  const sending = buffer;
  buffer = createBuffer();
  try {
    const ch = client.channels.cache.get(LOGS_CHANNEL_ID)
      ?? await client.channels.fetch(LOGS_CHANNEL_ID).catch(() => null);
    if (!ch) throw new Error('could not find the logs channel');
    await ch.send({ ...buildLogPost(sending), allowedMentions: { parse: [] } });
  } catch (err) {
    // Put the unsent lines back in front of anything logged since, within the cap.
    buffer.info  = sending.info.concat(buffer.info).slice(-MAX_LINES);
    buffer.error = sending.error.concat(buffer.error).slice(-MAX_LINES);
    buffer.droppedInfo  += sending.droppedInfo;
    buffer.droppedError += sending.droppedError;
    buffer.since = sending.since;
    // Write straight to stderr so this message isn't copied into the buffer.
    process.stderr.write(`[bot-logs] Failed to post, keeping the lines for next hour: ${err.message}\n`);
  }
}

module.exports = function setupBotLogs(client) {
  interceptConsole();

  // First post at the next top of the hour, then hourly.
  const now          = new Date();
  const msToNextHour = (60 - now.getMinutes()) * 60 * 1000 - now.getSeconds() * 1000;

  setTimeout(() => {
    postLogs(client);
    setInterval(() => postLogs(client), POST_INTERVAL_MS);
  }, msToNextHour);

  console.log(`[bot-logs] Started, first post in ${Math.round(msToNextHour / 60000)}min, then hourly.`);
};
module.exports.buildLogPost = buildLogPost;
module.exports._internal = { push, createBuffer, getBuffer: () => buffer, setBuffer: (b) => { buffer = b; }, postLogs };
