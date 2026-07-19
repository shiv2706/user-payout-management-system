'use strict';

const express = require('express');
const { createApp } = require('../app');
const { buildRouter } = require('./routes');

/** Create an Express app bound to a wired application (for tests or serving). */
function createHttpServer(appOpts = {}) {
  const app = createApp(appOpts);
  const server = express();
  server.use(express.json());
  server.use('/api', buildRouter(app));
  server.locals.app = app;
  return { server, app };
}

// Start listening only when run directly (`npm start`).
if (require.main === module) {
  const port = process.env.PORT || 3000;
  const { server } = createHttpServer();
  server.listen(port, () => {
    console.log(`Affiliate payout API listening on http://localhost:${port}/api`);
  });
}

module.exports = { createHttpServer };
