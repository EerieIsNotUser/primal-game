'use strict';
const { labCommand } = require('../modules/pageCommand');

// /patchimpact: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'patchimpact',
  description: 'Every item before and after the latest balance change',
  page: 'patch-impact',
  options: [{ kind: 'string', name: 'type', description: 'Narrow to one kind (default: everything)', choices: [{ name: 'Dinosaurs', value: 'dino' }, { name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] }
  ],
});
