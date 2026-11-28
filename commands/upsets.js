'use strict';
const { labCommand } = require('../modules/pageCommand');

// /upsets: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'upsets',
  description: 'Weapon against dinosaur results that defy the odds',
  page: 'upsets',
  options: [],
});
