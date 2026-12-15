// Project keys ("DF") and their reserved aliases. Ticket ids stay global; a key only has to match the ticket's project.
import { db, row, rows, transaction } from './db.ts';

export const KEY_PATTERN = /^[A-Z]{2,5}$/;
const PAD = 'PR';

/** Letters of a name as uppercase ASCII, accents dropped. */
const letters = (value: string) => value.normalize('NFD').replace(/[^A-Za-z]/g, '').toUpperCase();

/** Derives 2-5 uppercase letters from a project name; short or empty names are padded from "PR". */
export function deriveKey(name: string): string {
  const words = name.normalize('NFD').split(/[^A-Za-z]+/).map(letters).filter(Boolean);
  let base = words.length > 1 ? words.map(w => w[0]).join('') : (words[0] || '');
  if (words.length > 1 && base.length < 3) base = words.join('');
  base = base.slice(0, 5);
  for (let i = 0; base.length < 2; i++) base += PAD[i % PAD.length];
  return base;
}

/** "A".."Z", "AA".."ZZ", ... for n = 1, 2, ... */
function alphabetic(n: number): string {
  let out = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + (n - 1) % 26) + out;
  return out;
}

/** The first free key derived from the name; collisions get deterministic alphabetic suffixes within five characters. */
export function generateKey(name: string, taken: Set<string>): string {
  const base = deriveKey(name);
  if (!taken.has(base)) return base;
  for (let n = 1; n < 26 ** 3; n++) {
    const suffix = alphabetic(n);
    const candidate = base.slice(0, 5 - suffix.length) + suffix;
    if (candidate.length >= 2 && !taken.has(candidate)) return candidate;
  }
  throw new Error('No free project key');
}

/** Every key in use, current or reserved, optionally ignoring what one project owns. */
export function takenKeys(exceptProject = 0): Set<string> {
  return new Set([
    ...rows("SELECT key FROM projects WHERE key<>'' AND id<>?", exceptProject).map(x => String(x.key)),
    ...rows('SELECT key FROM project_key_aliases WHERE project_id<>?', exceptProject).map(x => String(x.key))
  ]);
}

/** Gives every project without a key one. The oldest project keeps "DF" because stored references already use it. */
export function ensureProjectKeys() {
  const missing = rows("SELECT id,name FROM projects WHERE key='' ORDER BY id");
  if (!missing.length) return;
  transaction(() => {
    const taken = takenKeys();
    for (const project of missing) {
      const preferred = project.id === (row('SELECT MIN(id) AS id FROM projects')!.id) && !taken.has('DF') ? 'DF' : generateKey(String(project.name), taken);
      taken.add(preferred);
      db.prepare('UPDATE projects SET key=? WHERE id=?').run(preferred, project.id);
    }
  });
}

export function newProjectKey(name: string, requested?: string): string {
  ensureProjectKeys();
  const taken = takenKeys();
  if (requested?.trim()) {
    const key = validateKey(requested);
    if (taken.has(key)) throw new KeyError(`Project key ${key} is already in use`);
    return key;
  }
  return generateKey(name, taken);
}

export class KeyError extends Error {}

export function validateKey(value: string): string {
  const key = value.trim().toUpperCase();
  if (!KEY_PATTERN.test(key)) throw new KeyError('A project key is 2-5 letters from A to Z');
  return key;
}

/** Renames a project key. The old key stays reserved for this project so stored references keep resolving. */
export function renameProjectKey(projectId: number, requested: string) {
  const key = validateKey(requested);
  const current = String(row('SELECT key FROM projects WHERE id=?', projectId)?.key || '');
  if (key === current) return;
  if (takenKeys(projectId).has(key)) throw new KeyError(`Project key ${key} is already in use`);
  transaction(() => {
    if (current) db.prepare('INSERT OR IGNORE INTO project_key_aliases(key,project_id) VALUES (?,?)').run(current, projectId);
    db.prepare('DELETE FROM project_key_aliases WHERE key=?').run(key);
    db.prepare('UPDATE projects SET key=? WHERE id=?').run(key, projectId);
  });
}

export function aliasesOf(projectId: number): string[] {
  return rows('SELECT key FROM project_key_aliases WHERE project_id=? ORDER BY key', projectId).map(x => String(x.key));
}
