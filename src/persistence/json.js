// JSON-file backend (default; single instance). Writes the whole document set atomically.
const fs = require('fs');
const path = require('path');

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', '..', 'data', 'db.json');

module.exports = {
  kind: 'json',
  async init() {},
  async load() {
    try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return {}; }
  },
  async save({ db }) { this.saveSync(db); },
  saveSync(db) {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DATA_FILE);
  },
  async loadRows() { return []; },
  async findOne() { return null; },
  async ping() { return true; },
  async close() {},
  file: DATA_FILE,
};
