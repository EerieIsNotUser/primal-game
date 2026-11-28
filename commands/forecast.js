'use strict';
const { SlashCommandBuilder } = require('discord.js');
const { find } = require('../modules/analyticsPages');
const { postPage } = require('../modules/pageCommand');

// /forecast: where one item's win rate is likely to go, as a drawn card. With no item it picks the newest release with enough rounds.
const page = find('forecast');
module.exports = {
  page,
  data: new SlashCommandBuilder()
    .setName('forecast')
    .setDescription('Where an item win rate is likely to go in the coming weeks')
    .addStringOption(o => o.setName('item').setDescription('Item name, like "Anky" (leave empty for the newest release)'))
    .addStringOption(o => o.setName('type').setDescription('Narrow the name to dinosaurs, weapons or vehicles').addChoices({ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }))
    .addIntegerOption(o => o.setName('weeks').setDescription('How many weeks ahead').addChoices({ name: '1 week', value: 1 }, { name: '2 weeks', value: 2 }, { name: '3 weeks', value: 3 }, { name: '4 weeks', value: 4 }, { name: '6 weeks', value: 6 }, { name: '8 weeks', value: 8 })),
  async execute(interaction, deps = {}) {
    const o = interaction.options;
    return postPage(interaction, deps, page, 'forecast', { item: o.getString('item'), type: o.getString('type'), weeks: o.getInteger('weeks') });
  },
};
