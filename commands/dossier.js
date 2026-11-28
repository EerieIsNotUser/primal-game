'use strict';
const { labCommand } = require('../modules/pageCommand');

// /dossier: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'dossier',
  description: 'Everything about one item on a single card',
  page: 'dossier',
  options: [{ kind: 'string', name: 'item', description: 'Item name, like "Anky"', required: true },
    { kind: 'string', name: 'type', description: 'Narrow the name to one kind', choices: [{ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] }
  ],
});
