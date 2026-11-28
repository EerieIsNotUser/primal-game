'use strict';
const { SlashCommandBuilder } = require('discord.js');
const { reply } = require('./imageCommand');
const { find } = require('./analyticsPages');

// One analytics page as a picture. The website opens the real page in a browser and sends back a high-resolution photo of it
// (/api/bot/image, kind "shot"), so a command shows exactly what the page shows and new data appears with no change here.
async function postPage(interaction, deps, page, tag) {
  await interaction.deferReply();
  return reply(interaction, deps, {
    params: { kind: 'shot', page: page.key },
    file: `${page.key}.png`,
    label: `Open ${page.label}`.slice(0, 80),
    path: page.path,
    tag,
  });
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

module.exports = { postPage, pageCommand };
