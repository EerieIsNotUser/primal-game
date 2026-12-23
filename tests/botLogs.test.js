// The hourly log post fits Discord's limits and keeps lines when a post fails.
// Run: node tests/botLogs.test.js   (stubs discord.js, so no install is needed)
const assert = require('assert');
const Module = require('module');

// Minimal stand-in for discord.js's AttachmentBuilder.
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'discord.js') return { AttachmentBuilder: class { constructor(buf, o) { this.attachment = buf; this.name = o.name; } } };
  return origLoad.call(this, req, ...rest);
};
const botLogs = require('../modules/bot-logs');
const { buildLogPost, _internal } = botLogs;

let n = 0;
const test = async (name, fn) => { try { await fn(); n++; console.log('  ok  ', name); } catch (e) { console.error('  FAIL', name, '\n', e); process.exitCode = 1; } };

(async () => {
  await test('an hour of long lines goes in a file, and the message stays short', () => {
    const buf = _internal.createBuffer();
    for (let i = 0; i < 3000; i++) buf.info.push(`[10:00:00] ${'x'.repeat(200)} ${i}`);
    buf.error.push('[10:00:01] boom');
    const post = buildLogPost(buf);
    assert.ok(post.content.length < 2000, 'message under 2,000 characters');
    assert.ok(!post.embeds, 'no embed');
    assert.strictEqual(post.files.length, 1);
    const text = post.files[0].attachment.toString('utf8');
    assert.ok(text.startsWith('ERRORS (1)'), 'errors come first');
    assert.ok(text.includes(' 2999'), 'every line is kept');
    assert.ok(/3,000 info lines, 1 error\./.test(post.content), post.content);
  });

  await test('a quiet hour posts one line and no file', () => {
    const post = buildLogPost(_internal.createBuffer());
    assert.ok(post.content.endsWith('Nothing was logged.'));
    assert.strictEqual(post.files, undefined);
  });

  await test('the buffer is capped and the overflow is counted', () => {
    _internal.setBuffer(_internal.createBuffer());
    for (let i = 0; i < 5010; i++) _internal.push('info', [`line ${i}`]);
    const b = _internal.getBuffer();
    assert.strictEqual(b.info.length, 5000);
    assert.strictEqual(b.droppedInfo, 10);
    assert.ok(/5,010 info lines/.test(buildLogPost(b).content));
  });

  await test('lines naming the AI are not copied', () => {
    _internal.setBuffer(_internal.createBuffer());
    _internal.push('info', ['Co-Authored-By: Claude']);
    assert.strictEqual(_internal.getBuffer().info.length, 0);
  });

  await test('a failed post keeps the lines for the next hour; a good one clears them', async () => {
    const errWrite = process.stderr.write; process.stderr.write = () => true;
    try {
      _internal.setBuffer(_internal.createBuffer());
      _internal.push('error', ['first']);
      const failing = { channels: { cache: new Map([['1521953749139062926', { send: async () => { throw new Error('nope'); } }]]) } };
      await _internal.postLogs(failing);
      assert.strictEqual(_internal.getBuffer().error.length, 1, 'kept after a failure');
      const sent = [];
      const working = { channels: { cache: new Map([['1521953749139062926', { send: async (m) => { sent.push(m); } }]]) } };
      await _internal.postLogs(working);
      assert.strictEqual(sent.length, 1);
      assert.deepStrictEqual(sent[0].allowedMentions, { parse: [] }, 'log lines can never ping anyone');
      assert.strictEqual(_internal.getBuffer().error.length, 0, 'cleared after it went');
    } finally { process.stderr.write = errWrite; }
  });

  console.log(`${n} bot-logs tests passed`);
})();
