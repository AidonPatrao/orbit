import { createApp } from '../server.js';
import { seedDatabase } from '../seed.js';
import { pool } from '../db.js';
import { config } from '../config.js';

// Fail closed before invoking the shop's destructive seed operation.
const schema = process.env.TEST_SCHEMA;
const { rows } = await pool.query('SELECT current_schema() AS name');
if (!/^bench_[a-f0-9]{32}$/.test(schema) || rows[0].name !== schema) {
  throw Error('Missing test schema');
}
await seedDatabase();
const server = createApp().listen(0, '127.0.0.1', () => {
  process.send({ port: server.address().port, max: config.dbPoolMax });
});
process.on('disconnect', () => process.exit());
