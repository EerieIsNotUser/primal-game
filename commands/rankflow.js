'use strict';
const { SlashCommandBuilder } = require('discord.js');
const { find } = require('../modules/analyticsPages');
const { postPage } = require('../modules/pageCommand');

// /rankflow: which tier each item sat in before and where it sits now, as a drawn card.
const page = find('rank-flow');
module.exports = {
  page,
  data: new SlashCommandBuilder()
    .setName('rankflow')
    .setDescription('Who moved tiers: before and now')
    .addStringOption(o => o.setName('type').setDescription('Dinosaurs, weapons or vehicles').addChoices({ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }))
    .addIntegerOption(o => o.setName('period').setDescription('Length of each window').addChoices({ name: '14 days', value: 14 }, { name: '28 days', value: 28 })),
  async execute(interaction, deps = {}) {
    const o = interaction.options;
    return postPage(interaction, deps, page, 'rankflow', { type: o.getString('type'), days: o.getInteger('period') });
  },
};
