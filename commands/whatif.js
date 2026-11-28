'use strict';
const { labCommand } = require('../modules/pageCommand');

// /whatif: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'whatif',
  description: 'What a buff or nerf of a few points would do to an item',
  page: 'whatif',
  options: [
    { kind: 'string', name: 'item', description: 'Item name, like "Anky"', required: true },
    { kind: 'integer', name: 'points', description: 'Win rate change in points', required: true, choices: [{ name: '-8', value: -8 }, { name: '-5', value: -5 }, { name: '-3', value: -3 }, { name: '-2', value: -2 }, { name: '-1', value: -1 }, { name: '+1', value: 1 }, { name: '+2', value: 2 }, { name: '+3', value: 3 }, { name: '+5', value: 5 }, { name: '+8', value: 8 }] },
    { kind: 'string', name: 'type', description: 'Narrow the name to one kind', choices: [{ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] }
  ],
});
