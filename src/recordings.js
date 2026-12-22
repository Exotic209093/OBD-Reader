// Recorded live sessions on disk ("Drives"): every live session and finished
// guided check. Two files each:
//   <id>.jsonl  a header line, then one line per sample, written as it goes, so
//               a crash or a flat laptop battery loses a second or two at most
//   <id>.json   the summary the list shows, written at the end (and rebuilt
//               from the samples if it is missing)
const fs = require('node:fs');
const path = require('node:path');
const { summarise } = require('./drive');
const { samplesToCsv } = require('./live');

const FLUSH_MS = 2000;
const MIN_SAMPLES = 10; // shorter drives are not worth keeping
const MAX_POINTS = 3000; // samples sent to the page for the charts

const round3 = (v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);

class Recording {
  constructor(store, meta) {
    this.store = store;
    this.meta = meta;
    this.samples = [];
    this.pending = [`${JSON.stringify({ ...meta, format: 1 })}\n`];
    this.flushedAt = Date.now();
    this.closed = false;
  }

  push({ t, values, misfires }) {
    if (this.closed) return;
    const sample = { t, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, round3(v)])), misfires: misfires || [] };
    this.samples.push(sample);
    this.pending.push(`${JSON.stringify(sample)}\n`);
    if (Date.now() - this.flushedAt >= FLUSH_MS) this.flush();
  }

  flush() {
    if (this.pending.length) fs.appendFileSync(this.store.file(this.meta.id, 'jsonl'), this.pending.join(''));
    this.pending = [];
    this.flushedAt = Date.now();
  }

  // Closes the recording and returns its summary, or null if it was too short
  // (or thrown away) and has been removed. extra: e.g. { result } of a check.
  finish(extra = {}, { discard = false } = {}) {
    if (this.closed) return null;
    this.closed = true;
    if (discard || (this.samples.length < MIN_SAMPLES && !extra.result)) {
      this.pending = [];
      this.store.remove(this.meta.id);
      return null;
    }
    this.flush();
    return this.store.writeSummary(this.meta, this.samples, extra);
  }
}

class Recordings {
  constructor(dir) {
    this.dir = dir;
    this.current = null;
    fs.mkdirSync(dir, { recursive: true });
  }

  file(id, ext) {
    if (typeof id !== 'string' || !/^[\w-]{1,60}$/.test(id)) throw new Error('Bad recording id');
    return path.join(this.dir, `${id}.${ext}`);
  }

  // meta: { kind: 'drive' | 'check', check, car, vin, make, protocol, ignition, o2Layout }
  start(meta, at = new Date()) {
    const id = at.toISOString().replace(/[:.]/g, '-');
    this.current = new Recording(this, { ...meta, id, startedAt: at.toISOString() });
    return this.current;
  }

  writeSummary(meta, samples, extra = {}) {
    const record = { ...meta, ...extra, summary: summarise(samples, { ignition: meta.ignition }) };
    fs.writeFileSync(this.file(meta.id, 'json'), JSON.stringify(record, null, 2));
    return record;
  }

  // { meta, samples } from the sample file. A half-written last line is dropped.
  read(id) {
    const [head, ...lines] = fs.readFileSync(this.file(id, 'jsonl'), 'utf8').split('\n');
    const samples = [];
    for (const line of lines) {
      if (!line) continue;
      try {
        samples.push(JSON.parse(line));
      } catch {
        break;
      }
    }
    const { format, ...meta } = JSON.parse(head);
    return { meta, samples };
  }

  // Newest first. Recordings without a summary (the app was closed or crashed
  // mid-drive) get one now, except the one being recorded.
  list() {
    const recording = this.current && !this.current.closed ? this.current.meta.id : null;
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => f.slice(0, -6))
      .filter((id) => id !== recording)
      .sort()
      .reverse()
      .map((id) => {
        try {
          const known = this.file(id, 'json');
          if (fs.existsSync(known)) return JSON.parse(fs.readFileSync(known, 'utf8'));
          const { meta, samples } = this.read(id);
          // A check cut short has no result, so there is nothing to show.
          return samples.length && meta.kind !== 'check' ? this.writeSummary(meta, samples) : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  // Summary plus samples thinned to what a chart can show.
  load(id, maxPoints = MAX_POINTS) {
    const { meta, samples } = this.read(id);
    let record;
    try {
      record = JSON.parse(fs.readFileSync(this.file(id, 'json'), 'utf8'));
    } catch {
      record = this.writeSummary(meta, samples);
    }
    const step = Math.max(1, Math.ceil(samples.length / maxPoints));
    return { ...record, samples: samples.filter((_, i) => i % step === 0 || i === samples.length - 1) };
  }

  csv(id) {
    return samplesToCsv(this.read(id).samples);
  }

  remove(id) {
    for (const ext of ['jsonl', 'json']) fs.rmSync(this.file(id, ext), { force: true });
  }
}

module.exports = { Recordings, Recording, MIN_SAMPLES };
