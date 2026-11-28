'use strict';
const { labCommand } = require('../modules/pageCommand');

// /weatherpicks: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'weatherpicks',
  description: 'Who does better and worse in a kind of weather',
  page: 'weather-picks',
  options: [{ kind: 'string', name: 'weather', description: 'Which weather', choices: [{ name: 'Day', value: 'Day' }, { name: 'Dusk', value: 'Dusk' }, { name: 'Hurricane', value: 'Hurricane' }, { name: 'Night', value: 'Night' }, { name: 'Noon', value: 'Noon' }] }
  ],
});
