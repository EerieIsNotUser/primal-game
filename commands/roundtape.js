'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /roundtape: the analytics "round-tape" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'roundtape', description: 'The most recent rounds as a tape: who won and how big', page: 'round-tape' });
