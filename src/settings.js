// The user's app settings: one small JSON file in the app's data folder.
const fs = require('node:fs');
const { UNITS } = require('./units');

// Known settings and the values each may take. Anything else is refused.
const ALLOWED = { units: UNITS };

class Settings {
  constructor(file, defaults = {}) {
    this.file = file;
    this.values = { units: 'km', ...defaults };
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [k, allowed] of Object.entries(ALLOWED)) if (saved && allowed.includes(saved[k])) this.values[k] = saved[k];
    } catch {
      // No settings saved yet, or the file is damaged: use the defaults.
    }
  }

  all() {
    return { ...this.values };
  }

  get(key) {
    return this.values[key];
  }

  set(key, value) {
    if (!Object.hasOwn(ALLOWED, key) || !ALLOWED[key].includes(value)) throw new Error('Invalid setting.');
    this.values[key] = value;
    fs.writeFileSync(this.file, JSON.stringify(this.values, null, 2));
    return this.all();
  }
}

module.exports = { Settings };
