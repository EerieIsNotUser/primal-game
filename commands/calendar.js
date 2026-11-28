'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /calendar: the analytics "calendar" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'calendar', description: 'Rounds and win rate day by day on a calendar', page: 'calendar' });
