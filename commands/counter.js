'use strict';
const { labCommand } = require('../modules/pageCommand');

// /counter: a lab card (see the website's lib/botImage/pagecards/pages/lab*.js), drawn on the site and posted as a picture.
module.exports = labCommand({
  name: 'counter',
  description: 'What does well against a dinosaur, or which dinosaurs a weapon beats',
  page: 'counter',
  options: [
    { kind: 'string', name: 'item', description: 'A dinosaur or weapon, like "T-Rex" or "LMG"', required: true },
    { kind: 'string', name: 'type', description: 'Say which kind if the name could be either', choices: [{ name: 'Dinosaur', value: 'dino' }, { name: 'Weapon', value: 'weapon' }] }
  ],
});
