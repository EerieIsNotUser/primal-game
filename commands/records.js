'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /records: the analytics "records" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'records', description: 'All-time highs, lows and streaks', page: 'records' });
