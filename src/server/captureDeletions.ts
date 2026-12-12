import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openCaptureDeletions(filename: string) {
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(filename);
  database.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS deleted_captures (id TEXT PRIMARY KEY NOT NULL);
  `);
  const insert = database.prepare('INSERT OR IGNORE INTO deleted_captures (id) VALUES (?)');
  const select = database.prepare('SELECT id FROM deleted_captures');
  return {
    list: () => select.all().map((row) => String(row.id)),
    record: (id: string) => { insert.run(id); },
    close: () => database.close(),
  };
}
