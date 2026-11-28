'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /glance: the analytics "glance" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'glance', description: 'Balance at a glance: what is out of balance this week', page: 'glance' });
