'use strict';
const { pageCommand } = require('../modules/pageCommand');

// /metahealth: the analytics "meta-health" page as a picture (see modules/pageCommand.js).
module.exports = pageCommand({ name: 'metahealth', description: 'How many items sit inside the healthy win-rate band', page: 'meta-health' });
