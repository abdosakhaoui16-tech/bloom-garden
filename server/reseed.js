
import { initializeDatabase, pool } from './db.js';

try {
  await initializeDatabase();
  console.log('Bloom Garden PostgreSQL database is ready.');
} catch (error) {
  console.error('Database initialization failed:', error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
