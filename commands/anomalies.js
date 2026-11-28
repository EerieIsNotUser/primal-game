'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /anomalies: the analytics "anomalies" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'anomalies', description: 'Items whose win rate jumped or dropped unusually', page: 'anomalies' });
