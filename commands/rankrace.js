'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /rankrace: the analytics "rank-race" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'rankrace', description: 'How items climbed and fell in the rankings week by week', page: 'rank-race' });
