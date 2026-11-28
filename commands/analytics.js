'use strict';
const { SlashCommandBuilder } = require('discord.js');
const { find, search } = require('../modules/analyticsPages');
const { postPage } = require('../modules/pageCommand');

// ─── /analytics ───────────────────────────────────────────────────────────────
// Any page of the analytics website as a picture: type a few letters of the page name and pick it. The website photographs the real
// page at twice the screen resolution, so what posts here is what staff see there.

module.exports = {
  data: new SlashCommandBuilder()
    .setName('analytics')
    .setDescription('Post any analytics page as a picture')
    .addStringOption(o => o.setName('page').setDescription('Start typing a page name, like "tier" or "peak"').setRequired(true).setAutocomplete(true)),

  async autocomplete(interaction) {
    await interaction.respond(search(interaction.options.getFocused()));
  },

  async execute(interaction, deps = {}) {
    const page = find(interaction.options.getString('page'));
    if (!page) return interaction.reply({ content: 'I do not know that page. Start typing a name and pick one from the list.', ephemeral: true });
    return postPage(interaction, deps, page, 'analytics');
  },
};
