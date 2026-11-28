'use strict';
const { labCommand } = require('../modules/pageCommand');

// /buildcheck: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'buildcheck',
  description: 'The best and worst partners for a weapon or a vehicle',
  page: 'buildcheck',
  options: [
    { kind: 'string', name: 'item', description: 'A weapon or vehicle, like "LMG"', required: true }
  ],
});
