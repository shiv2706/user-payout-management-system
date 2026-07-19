'use strict';

// CLI entrypoint: `npm run migrate`
const { openDb, migrate } = require('./index');

const db = openDb();
migrate(db);
console.log('✔ Schema applied to', db.name);
db.close();
