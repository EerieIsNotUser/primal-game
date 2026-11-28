'use strict';
const { SlashCommandBuilder } = require('discord.js');
const { reply } = require('./imageCommand');
const { find, isDrawn } = require('./analyticsPages');

// One analytics page as a picture. A page with a drawn card (kind "page") comes back as a card in the house style; a page not drawn yet
// is still photographed from the site (kind "shot") until its card exists.
async function postPage(interaction, deps, page, tag) {
  await interaction.deferReply();
  return reply(interaction, deps, {
    params: { kind: isDrawn(page.key) ? 'page' : 'shot', page: page.key },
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
