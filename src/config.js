// Loads the editable JSON config files. Re-reads a file whenever its mtime changes,
// so a manager can edit the mapping without a code change or restart.
// If an edit makes a file invalid, the last good version stays in use and the error is logged.
const fs = require('fs');
const path = require('path');

const CONFIG_DIR = process.env.SERVTEK_CONFIG_DIR || path.join(__dirname, '..', 'config');
const cache = {};

function loadJson(file, validate) {
  const full = path.join(CONFIG_DIR, file);
  let mtime;
  try { mtime = fs.statSync(full).mtimeMs; } catch (e) {
    if (cache[file]) return cache[file].value;
    throw new Error(`Config file missing: ${full}`);
  }
  if (cache[file] && cache[file].mtime === mtime) return cache[file].value;
  try {
    const value = JSON.parse(fs.readFileSync(full, 'utf8'));
    validate(value);
    if (cache[file]) console.log(`[config] reloaded ${file}`);
    cache[file] = { mtime, value };
  } catch (e) {
    console.error(`[config] ${file} is invalid, keeping previous version: ${e.message}`);
    if (!cache[file]) throw e;
    cache[file].mtime = mtime; // don't re-log every call
  }
  return cache[file].value;
}

function validateMain(c) {
  if (!c.sides || typeof c.sides !== 'object') throw new Error('"sides" is required');
  const sideIds = Object.keys(c.sides);
  if (sideIds.length < 1) throw new Error('at least one side is required');
  for (const id of sideIds) if (!c.sides[id].label) throw new Error(`side "${id}" needs a label`);
  if (!Array.isArray(c.sections) || !c.sections.length) throw new Error('"sections" must be a non-empty list');
  const seen = new Set();
  for (const s of c.sections) {
    if (!s.id || !s.label) throw new Error('each section needs id and label');
    if (seen.has(s.id)) throw new Error(`duplicate section id "${s.id}"`);
    seen.add(s.id);
    if (!c.sides[s.side]) throw new Error(`section "${s.id}" maps to unknown side "${s.side}"`);
  }
  if (!(c.overdue_minutes > 0)) throw new Error('"overdue_minutes" must be > 0');
}

function validateDrinks(d) {
  if (!Array.isArray(d.drinks)) throw new Error('"drinks" must be a list');
  for (const x of d.drinks) if (!x.name) throw new Error('each drink needs a name');
}

const getConfig = () => loadJson('servtek.config.json', validateMain);
const getDrinks = () => loadJson('drinks.json', validateDrinks).drinks;

function sectionById(id) { return getConfig().sections.find(s => s.id === id); }
function sideIds() { return Object.keys(getConfig().sides); }
function overdueMs() { return getConfig().overdue_minutes * 60 * 1000; }

// Public view sent to clients (strips _notes).
function publicConfig() {
  const c = getConfig();
  return {
    sides: Object.fromEntries(Object.entries(c.sides).map(([id, s]) => [id, { label: s.label, header: s.header || s.label }])),
    sections: c.sections.map(s => ({ id: s.id, label: s.label, seats: s.seats || '', side: s.side })),
    overdue_minutes: c.overdue_minutes,
    drinks: getDrinks().map(d => ({ name: d.name, quick: !!d.quick, aliases: d.aliases || [] })),
  };
}

module.exports = { getConfig, getDrinks, sectionById, sideIds, overdueMs, publicConfig, CONFIG_DIR };
