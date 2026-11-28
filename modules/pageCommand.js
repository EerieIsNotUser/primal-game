'use strict';
const { SlashCommandBuilder } = require('discord.js');
const { AttachmentBuilder } = require('discord.js');
const { reply, linkRow } = require('./imageCommand');
const { fetchImage, SiteImageError } = require('./siteImage');
const { find, isAlias, ALIAS } = require('./analyticsPages');

// One analytics page as a picture: a card drawn in the house style (kind "page"), or, for the pages the bot already draws through its own
// commands, those same pictures (see ALIAS in analyticsPages.js). There is no photo of the site any more.
async function postPage(interaction, deps, page, tag, opts = {}) {
  await interaction.deferReply();
  if (isAlias(page.key)) return postAlias(interaction, deps, page, tag, opts);
  const extra = {};
  if (opts.type) extra.type = opts.type;
  if (opts.days) extra.days = opts.days;
  if (opts.item) extra.item = String(opts.item).slice(0, 60);
  if (opts.weeks) extra.weeks = opts.weeks;
  for (const k of ['item2', 'map', 'weather', 'mode']) if (opts[k]) extra[k] = String(opts[k]).slice(0, 60);
  if (opts.points != null) extra.points = opts.points;
  return reply(interaction, deps, {
    params: { kind: 'page', page: page.key, ...extra },
    file: `${page.key}.png`,
    label: `Open ${page.label}`.slice(0, 80),
    path: page.path,
    tag,
  });
}

// A page the bot already draws through its own commands: one or more pictures of the existing kinds, with the same defaults as that command.
async function postAlias(interaction, deps, page, tag, opts = {}) {
  const get = deps.fetchImage ?? fetchImage, a = ALIAS[page.key];
  const base = { lobby: opts.lobby ?? 'main', range: opts.range ?? a.range, size: 'all' };
  try {
    const pngs = await Promise.all(a.kinds.map(kind => get({ kind, ...base })));
    return await interaction.editReply({ files: pngs.map((png, i) => new AttachmentBuilder(png, { name: `${page.key}${pngs.length > 1 ? `-${i + 1}` : ''}.png` })), components: [linkRow(`Open ${page.label}`.slice(0, 80), page.path)] });
  } catch (err) {
    if (!(err instanceof SiteImageError) || err.status >= 500 || err.status === 0 || err.status === 401) console.error(`[${tag}]`, err.message);
    return interaction.editReply(err instanceof SiteImageError ? err.userMessage : 'Something went wrong drawing that.');
  }
}

// A command that always posts the same page (for example /weekly).
function pageCommand({ name, description, page: key }) {
  const page = find(key);
  if (!page) throw new Error(`unknown analytics page: ${key}`);
  return {
    page,
    data: new SlashCommandBuilder().setName(name).setDescription(description.slice(0, 100)),
    async execute(interaction, deps = {}) { return postPage(interaction, deps, page, name); },
  };
}

// A command for one lab card with its own options. options: [{ kind: 'string' | 'integer', name, param (what the site calls it), description, required, choices }].
// Required options come first, as Discord asks.
function labCommand({ name, description, page: key, options = [] }) {
  const page = find(key);
  if (!page) throw new Error(`unknown analytics page: ${key}`);
  const data = new SlashCommandBuilder().setName(name).setDescription(description.slice(0, 100));
  for (const o of [...options].sort((a, b) => Number(!!b.required) - Number(!!a.required))) {
    const add = opt => { opt.setName(o.name).setDescription(o.description.slice(0, 100)).setRequired(!!o.required); if (o.choices) opt.addChoices(...o.choices); return opt; };
    if (o.kind === 'integer') data.addIntegerOption(add); else data.addStringOption(add);
  }
  return {
    page, lab: true, data,
    async execute(interaction, deps = {}) {
      const picked = {};
      for (const o of options) { const v = o.kind === 'integer' ? interaction.options.getInteger(o.name) : interaction.options.getString(o.name); if (v != null) picked[o.param ?? o.name] = v; }
      const { days, ...rest } = picked;
      return postPage(interaction, deps, page, name, { ...rest, days });
    },
  };
}

module.exports = { postPage, pageCommand, labCommand };
