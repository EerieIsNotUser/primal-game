'use strict';
const { labCommand } = require('../modules/pageCommand');

// /levelgrid: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'levelgrid',
  description: 'Dinosaur level against survivor level, as a grid',
  page: 'level-grid',
  options: [{ kind: 'string', name: 'mode', description: 'Game mode', choices: [{ name: 'Normal', value: 'Normal' }, { name: 'Double Trouble', value: 'Double Trouble' }, { name: 'Infection', value: 'Infection' }] }
  ],
});
