'use strict';
const { labCommand } = require('../modules/pageCommand');

// /spotlight: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'spotlight',
  description: 'Hidden gems and popular but weak picks',
  page: 'spotlight',
  options: [{ kind: 'string', name: 'type', description: 'Dinosaurs, weapons or vehicles', choices: [{ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] },
    { kind: 'integer', name: 'days', description: 'How many days to look at', choices: [{ name: '7 days', value: 7 }, { name: '14 days', value: 14 }, { name: '28 days', value: 28 }, { name: '56 days', value: 56 }, { name: '90 days', value: 90 }] }
  ],
});
