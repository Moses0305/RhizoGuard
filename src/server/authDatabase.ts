import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ServerAuthState } from './aiBridge.ts';

export function openAuthDatabase(filename: string) {
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(filename);
  database.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS auth_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      state TEXT NOT NULL
    );
  `);
  const initialize = database.prepare('INSERT OR IGNORE INTO auth_state (id, state) VALUES (1, ?)');
  const select = database.prepare('SELECT state FROM auth_state WHERE id = 1');
  const update = database.prepare('UPDATE auth_state SET state = ? WHERE id = 1');

  function read(): ServerAuthState {
    const row = select.get();
    if (typeof row?.state !== 'string') {
      throw new Error('Account database is missing its authentication state.');
    }
    return JSON.parse(row.state) as ServerAuthState;
  }

  return {
    initialize(initialState: ServerAuthState): void {
      initialize.run(JSON.stringify(initialState));
    },
    read,
    write<T extends { ok: boolean }>(change: (state: ServerAuthState) => T): T {
      // Serialize the read, existing account rules, and write across server processes.
      database.exec('BEGIN IMMEDIATE');
      try {
        const state = read();
        const result = change(state);
        if (result.ok) {
          update.run(JSON.stringify(state));
        }
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    close(): void {
      database.close();
    },
  };
}
