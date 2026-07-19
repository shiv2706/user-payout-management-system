'use strict';

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

/**
 * Opens (and initializes) a SQLite database.
 *
 * @param {string} [filename] - Path to the DB file. Use ':memory:' for tests.
 *                              Defaults to DATABASE_FILE env or ./data/payout.db
 * @returns {import('better-sqlite3').Database}
 */
function openDb(filename) {
  const target =
    filename || process.env.DATABASE_FILE || path.join(process.cwd(), 'data', 'payout.db');

  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }

  const db = new Database(target);
  // WAL improves read/write concurrency; foreign keys must be enabled per-connection.
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

/** Applies the schema DDL. Safe to run repeatedly (all statements are IF NOT EXISTS). */
function migrate(db) {
  const ddl = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(ddl);
  return db;
}

module.exports = { openDb, migrate };
