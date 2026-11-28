'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /forecast: the analytics "forecast" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'forecast', description: 'Whether current win rates are likely to hold', page: 'forecast' });
