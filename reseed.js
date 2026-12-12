// Explicitly reset and reseed the local development database.
import fs from 'node:fs';
import path from 'node:path';
const dataDir = path.resolve('data');
for (const file of ['bloom.db', 'bloom.db-wal', 'bloom.db-shm']) {
  const target = path.join(dataDir, file);
  if (fs.existsSync(target)) fs.unlinkSync(target);
}
await import('./db.js');
console.log('Database reset and seeded successfully.');
