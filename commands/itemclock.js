'use strict';
const { labCommand } = require('../modules/pageCommand');

// /itemclock: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'itemclock',
  description: 'When in the week an item does best',
  page: 'item-clock',
  options: [{ kind: 'string', name: 'item', description: 'Item name (default: the most played dinosaur)' },
    { kind: 'string', name: 'type', description: 'Narrow the name to one kind', choices: [{ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] }
  ],
});
