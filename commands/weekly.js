'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /weekly: the analytics "weekly" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'weekly', description: 'Last week in short: rounds, win rate, who moved', page: 'weekly' });
