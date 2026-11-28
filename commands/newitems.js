'use strict';
const { labCommand } = require('../modules/pageCommand');

// /newitems: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'newitems',
  description: 'How recent new items did from their first day',
  page: 'new-items',
  options: [],
});
