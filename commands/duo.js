'use strict';
const { labCommand } = require('../modules/pageCommand');

// /duo: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'duo',
  description: 'The best Double Trouble partners for a dinosaur',
  page: 'duo',
  options: [{ kind: 'string', name: 'dino', param: 'item', description: 'Dinosaur name, like "T-Rex"' }
  ],
});
