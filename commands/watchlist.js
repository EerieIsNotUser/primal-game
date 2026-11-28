'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /watchlist: the analytics "watchlist" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'watchlist', description: 'Items flagged as possibly too strong or too weak', page: 'watchlist' });
