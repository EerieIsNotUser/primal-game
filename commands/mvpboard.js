'use strict';
const { labCommand } = require('../modules/pageCommand');

// /mvpboard: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'mvpboard',
  description: 'Which weapons and vehicles carry the round (MVP rate)',
  page: 'mvp-board',
  options: [{ kind: 'string', name: 'type', description: 'Weapons or vehicles', choices: [{ name: 'Weapons', value: 'weapon' }, { name: 'Vehicles', value: 'vehicle' }] },
    { kind: 'integer', name: 'days', description: 'How many days to look at', choices: [{ name: '7 days', value: 7 }, { name: '14 days', value: 14 }, { name: '28 days', value: 28 }, { name: '56 days', value: 56 }, { name: '90 days', value: 90 }] }
  ],
});
