'use strict';
const { labCommand } = require('../modules/pageCommand');

// /versus: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'versus',
  description: 'Two items head to head: win rate, trend, maps and lobbies',
  page: 'versus',
  options: [{ kind: 'string', name: 'item', description: 'First item, like "Anky"', required: true },
    { kind: 'string', name: 'item2', description: 'Second item of the same kind', required: true },
    { kind: 'string', name: 'type', description: 'Narrow the names to one kind', choices: [{ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] }
  ],
});
