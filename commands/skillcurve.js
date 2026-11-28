'use strict';
const { labCommand } = require('../modules/pageCommand');

// /skillcurve: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'skillcurve',
  description: 'Who gains or loses as lobbies get more experienced',
  page: 'skill-curve',
  options: [{ kind: 'string', name: 'type', description: 'Dinosaurs, weapons or vehicles', choices: [{ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] }
  ],
});
