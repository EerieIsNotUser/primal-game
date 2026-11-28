'use strict';
const { labCommand } = require('../modules/pageCommand');

// /specialists: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'specialists',
  description: 'Who does better on a map than their own average',
  page: 'specialists',
  options: [{ kind: 'string', name: 'map', description: 'Which map', choices: [{ name: 'Canyon', value: 'Canyon' }, { name: 'Cavern', value: 'Cavern' }, { name: 'Jungle', value: 'Jungle' }, { name: 'Primal Park', value: 'Primal Park' }] },
    { kind: 'string', name: 'type', description: 'Dinosaurs, weapons or vehicles', choices: [{ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] }
  ],
});
