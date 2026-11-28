'use strict';
const { labCommand } = require('../modules/pageCommand');

// /modegap: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'modegap',
  description: 'Who is better in Double Trouble than in normal rounds',
  page: 'mode-gap',
  options: [{ kind: 'string', name: 'type', description: 'Dinosaurs, weapons or vehicles', choices: [{ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] }
  ],
});
