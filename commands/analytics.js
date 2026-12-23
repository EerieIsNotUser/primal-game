'use strict';
const { SlashCommandBuilder } = require('discord.js');
const { find, search } = require('../modules/analyticsPages');
const { LOBBIES, RANGES } = require('../modules/imageCommand');
const { postPage } = require('../modules/pageCommand');

// ─── /analytics ───────────────────────────────────────────────────────────────
// Any page of the analytics website as a picture: type a few letters of the page name and pick it. Every page comes back as a card drawn in the bot's own style
// (the same look as /breakdown, /peaktimes and /patchcompare). Options choose the kind of item and the number of days.

module.exports = {
  data: new SlashCommandBuilder()
    .setName('analytics')
    .setDescription('Post any analytics page as a picture')
    .addStringOption(o => o.setName('page').setDescription('Start typing a page name, like "tier" or "peak"').setRequired(true).setAutocomplete(true))
    .addStringOption(o => o.setName('type').setDescription('Dinosaurs, weapons or vehicles (pages that list items)').addChoices({ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }))
    .addIntegerOption(o => o.setName('days').setDescription('How many days to look at (pages that use a window)').addChoices({ name: '7 days', value: 7 }, { name: '14 days', value: 14 }, { name: '28 days', value: 28 }, { name: '56 days', value: 56 }, { name: '90 days', value: 90 }))
    .addStringOption(o => o.setName('item').setDescription('Item name (the forecast page)'))
    .addIntegerOption(o => o.setName('weeks').setDescription('Weeks ahead (the forecast page)').addChoices({ name: '1 week', value: 1 }, { name: '2 weeks', value: 2 }, { name: '3 weeks', value: 3 }, { name: '4 weeks', value: 4 }, { name: '6 weeks', value: 6 }, { name: '8 weeks', value: 8 }))
    .addStringOption(o => o.setName('lobby').setDescription('Lobby type (pages shared with /tierlist, /mapchart and the like)').addChoices(...LOBBIES))
    .addStringOption(o => o.setName('time_range').setDescription('Time period (pages shared with /tierlist, /mapchart and the like)').addChoices(...RANGES)),

  async autocomplete(interaction) {
    await interaction.respond(search(interaction.options.getFocused())).catch(() => {}); // the lookup can expire while the user types
  },

  async execute(interaction, deps = {}) {
    const page = find(interaction.options.getString('page'));
    if (!page) return interaction.reply({ content: 'I do not know that page. Start typing a name and pick one from the list.', ephemeral: true });
    const o = interaction.options;
    return postPage(interaction, deps, page, 'analytics', { type: o.getString('type'), days: o.getInteger('days'), item: o.getString('item'), weeks: o.getInteger('weeks'), lobby: o.getString('lobby'), range: o.getString('time_range') });
  },
};
