// Full logging for live sessions on CAN cars: every live value the car offers,
// the ones that matter while accelerating in every round, the rest in turn.
//
//   round = fast PIDs + fast engine values (measures.js) + one job in turn
//
// Guided checks and K-line/J1850 cars don't use this: they poll a short list
// (live.js), because every extra value there costs speed they need.
//
// Read-only: everything goes through the session's recorder(), so only
// READ_SIDS can reach the car.
const d = require('./decode');
const m = require('./measures');

const { PIDS, parsePids } = d;
const hex = (n) => n.toString(16).padStart(2, '0').toUpperCase();
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

const NARROWBAND = range(0x14, 0x1b);
const WIDEBAND = [...range(0x34, 0x3b), ...range(0x24, 0x2b)];
// The basics, asked for even when the car doesn't say what it supports.
const BASIC = new Set([0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x42, 0x46, 0x5c, 0x5e, ...NARROWBAND, ...range(0x24, 0x2b)]);
const MEDIUM = [0x04, 0x06, 0x44, 0x23, 0x6d, ...WIDEBAND, 0x0f, 0x10, 0x5e, 0x62];
const SLOW = [0x03, 0x05, 0x42, 0x07, 0x08, 0x09, 0x5c, 0x46, ...NARROWBAND, 0x43, 0x45, 0x47, 0x49, 0x4a, 0x4c, 0x61, 0x2e, 0x2f, 0x3c, 0x3d, 0x33];

const PIDS_PER_REQUEST = 6;
const LONG_LIST = 14; // engine values in one long request (OBDLink only)
const TRIES = 2; // timed runs of each way of asking
const MISSES = 3; // incomplete replies in a row before changing the way of asking
const NOISE_MS = 5; // a way of asking must be this much quicker to be preferred
const MAP_AGREES = 10; // kPa the two manifold pressure readings may differ

// CAN frames a reply of this many bytes takes.
const frameCount = (bytes) => (bytes <= 7 ? 1 : 1 + Math.ceil((bytes - 6) / 7));
const pidReplyBytes = (pids) => 1 + pids.reduce((n, p) => n + 1 + PIDS[p][0], 0);
const complete = (values, keys) => keys.every((k) => values[k] !== undefined);

class FullLog {
  // session: the LiveSession (elm, ask, request, framing, clock...).
  constructor(session, supported, make) {
    this.s = session;
    this.supported = supported;
    this.make = make;
    this.engine = null;
    this.measures = [];
    this.countPids = false; // tell the adapter how many frames to wait for
    this.style = null; // how engine values are asked for
    this.misses = 0; // incomplete PID replies in a row
    this.didMisses = 0; // the same for engine values
    this.mapScale = 1;
  }

  has(pid) {
    return Boolean(PIDS[pid]) && (this.supported.size ? this.supported.has(pid) : BASIC.has(pid));
  }

  // ---- setting up ----

  // Finds out what the car answers and the quickest way to ask for it.
  async prepare() {
    if (this.supported.has(0x4f)) {
      const { mapMax } = await this.s.request([0x4f]);
      if (mapMax) this.mapScale = mapMax / 255;
    }
    await this.findMeasures();
    this.plan();
    await this.timePids();
    if (this.measures.length) await this.timeMeasures();
    return {
      engine: this.measures.length ? this.engine.name : null,
      engineValues: this.measures.length,
      style: this.style ? this.style.name : null,
      // Highest manifold pressure (kPa) the car can report; null = no practical limit.
      mapLimit: this.measured.has('map') || this.has(0x87) ? null : Math.round(255 * this.mapScale),
    };
  }

  async findMeasures() {
    if (this.make !== 'vag' || this.s.framing !== 'can11') return;
    const reply = d.finalReply(await this.s.ask('22F191', 3000), 0x22, this.s.framing);
    if (!reply || !reply.ok) return;
    this.engine = m.engineFor(this.make, String.fromCharCode(...reply.data.slice(3)));
    if (!this.engine) return;
    const found = [];
    for (const spec of this.engine.values) {
      const got = m.parseReply(d.parseMessages(await this.s.ask(m.requestHex([spec]), 3000), this.s.framing), [spec]);
      if (got[spec.key] !== undefined) found.push(spec);
    }
    if (await this.mapAgrees(found)) this.measures = found;
  }

  // The same pressure read both ways must match, or the list isn't for this
  // engine computer and none of it can be trusted.
  async mapAgrees(found) {
    const spec = found.find((x) => x.key === 'map');
    if (!spec || !this.has(0x0b)) return false;
    for (let i = 0; i < 3; i++) {
      const before = (await this.s.request([0x0b])).map;
      const { map } = m.parseReply(d.parseMessages(await this.s.ask(m.requestHex([spec]), 3000), this.s.framing), [spec]);
      const after = (await this.s.request([0x0b])).map;
      // Between the two standard readings, give or take: the engine may be running.
      if (map >= Math.min(before, after) * this.mapScale - MAP_AGREES && map <= Math.max(before, after) * this.mapScale + MAP_AGREES) return true;
    }
    return false;
  }

  plan() {
    this.measured = new Set(this.measures.map((x) => x.key));
    const wanted = (pid) => this.has(pid) && !this.measured.has(PIDS[pid][1]);
    const map = this.has(0x87) ? 0x87 : 0x0b;
    // With boost from the engine values there is room for the mixture.
    const fast = this.measured.has('map') ? [0x0c, 0x0d, 0x11, 0x0e, 0x06, 0x44, 0x04] : [0x0c, 0x0d, map, 0x11, 0x04, 0x0e];
    this.fast = fast.filter(wanted).slice(0, PIDS_PER_REQUEST);
    const rest = (list) => list.filter(wanted).filter((p) => !this.fast.includes(p));
    this.medium = rest(MEDIUM);
    this.slow = rest(SLOW);
    this.fastMeasures = this.measures.filter((x) => x.tier === 1);
  }

  // Told how many frames to expect, an adapter answers at once instead of
  // waiting to see whether more is coming. Only used if it gives the same values.
  async timePids() {
    const keys = this.fast.map((p) => PIDS[p][1]);
    const plain = await this.time(() => this.s.request(this.fast), keys);
    const counted = await this.time(() => this.askPids(this.fast), keys);
    this.countPids = counted !== null && (plain === null || counted <= plain + NOISE_MS);
  }

  async timeMeasures() {
    const list = this.fastMeasures.length ? this.fastMeasures : this.measures;
    const keys = list.map((x) => x.key);
    const { elm } = this.s;
    const single = { name: 'one at a time', size: 1, ask: (x) => this.s.ask(m.requestHex(x), 3000) };
    const styles = [
      { name: 'three at a time, counted', size: 3, ask: (x) => this.s.ask(`${m.requestHex(x)} ${hex(frameCount(m.replyBytes(x))).slice(1)}`, 3000) },
      { name: 'three at a time', size: 3, ask: (x) => this.s.ask(m.requestHex(x), 3000) },
      single,
    ];
    if (elm.stn === null) await this.s.ask('STI', 3000);
    if (elm.stn) {
      const long = (name, frames) => ({ name, size: LONG_LIST, ask: (x) => this.s.quiet(() => elm.sendPayload(m.requestHex(x), 3000, { frames: frames(x) })) });
      styles.unshift(long('all at once, counted', (x) => frameCount(m.replyBytes(x))), long('all at once', () => null));
    }
    let best = null; // styles are in order of preference: fewest requests first
    for (const style of styles) {
      const ms = await this.time(() => this.askMeasures(list, style), keys);
      if (ms !== null && (!best || ms < best.ms - NOISE_MS)) best = { style, ms };
    }
    this.style = best ? best.style : single;
  }

  // ms per run, or null when a run didn't return every value.
  async time(run, keys) {
    if (!keys.length) return null;
    const started = Date.now();
    for (let i = 0; i < TRIES; i++) if (!complete(await run(), keys)) return null;
    return (Date.now() - started) / TRIES;
  }

  // ---- asking ----

  async askPids(pids) {
    const frames = frameCount(pidReplyBytes(pids));
    return parsePids(await this.s.ask(`01${pids.map(hex).join('')} ${hex(frames).slice(1)}`, 3000), this.s.framing);
  }

  async readPids(pids) {
    if (!pids.length) return {};
    if (!this.countPids) return this.s.request(pids);
    const keys = pids.map((p) => PIDS[p][1]).filter(Boolean);
    const got = await this.askPids(pids);
    if (complete(got, keys)) {
      this.misses = 0;
      return got;
    }
    // An engine that is silent (being started) says nothing about counting.
    const plain = await this.s.request(pids);
    if (complete(plain, keys) && ++this.misses >= MISSES) this.countPids = false;
    return plain;
  }

  async askMeasures(list, style) {
    const out = {};
    for (const part of chunks(list, style.size)) Object.assign(out, m.parseReply(d.parseMessages(await style.ask(part), this.s.framing), part));
    return out;
  }

  async readMeasures(list) {
    if (!list.length) return {};
    const got = await this.askMeasures(list, this.style);
    if (complete(got, list.map((x) => x.key))) this.didMisses = 0;
    else if (++this.didMisses >= MISSES) {
      this.didMisses = 0;
      await this.timeMeasures();
    }
    return got;
  }

  // ---- the rounds ----

  // What is read in turn, one job a round: medium and slow ones alternate.
  jobs(cylinders) {
    const pidJob = (pids) => () => this.readPids(pids);
    const didJobs = (tier) => chunks(this.measures.filter((x) => x.tier === tier), this.style ? this.style.size : 1).map((list) => () => this.readMeasures(list));
    const medium = [...chunks(this.medium, PIDS_PER_REQUEST).map(pidJob), ...didJobs(2)];
    const slow = [...chunks(this.slow, PIDS_PER_REQUEST).map(pidJob), ...didJobs(3)];
    if (!this.has(0x42)) slow.push(() => this.s.adapterVoltage());
    for (let i = 0; i < cylinders; i++) slow.push(() => this.misfire(i));
    if (!medium.length || !slow.length) return [...medium, ...slow];
    return Array.from({ length: Math.max(medium.length, slow.length) }, (_, i) => [medium[i % medium.length], slow[i % slow.length]]).flat();
  }

  async misfire(i) {
    const [now] = await this.s.misfires(i, 1);
    if (now) this.misfires = this.misfires.map((x) => (x.cylinder === now.cylinder ? now : x));
    return {};
  }

  // kPa -> bar above the air outside, and one name for the front lambda sensor.
  derive(v) {
    const over = (kpa) => (kpa - this.baro) / 100;
    if (v.map !== undefined) v.boost = over(v.map);
    if (v.mapTarget !== undefined) v.boostTarget = over(v.mapTarget);
    if (v.chargePressure !== undefined) v.chargeBoost = over(v.chargePressure);
    if (v.chargePressureTarget !== undefined) v.chargeBoostTarget = over(v.chargePressureTarget);
    if (v.lambda === undefined) {
      const front = WIDEBAND.map((p) => PIDS[p][1]).find((k) => v[k] !== undefined);
      if (front) v.lambda = v[front];
    }
    return v;
  }

  async run() {
    const { s } = this;
    this.baro = (await s.request([0x33])).baro ?? 101;
    this.misfires = await s.misfires();
    const jobs = this.jobs(this.misfires.length);
    let held = {};
    let fresh = false; // every job has been read since the engine last answered
    let turn = 0;
    let heard = Date.now();
    for (let round = 0; s.running; round++) {
      const pids = await this.readPids(this.fast);
      const answered = Object.keys(pids).length > 0;
      if (answered) {
        heard = Date.now();
        if (!this.measured.has('map') && !this.has(0x87) && pids.map !== undefined) pids.map *= this.mapScale;
        Object.assign(pids, await this.readMeasures(this.fastMeasures));
        if (!fresh) for (const job of jobs) Object.assign(held, await job());
        else if (jobs.length) Object.assign(held, await jobs[turn++ % jobs.length]());
        fresh = true;
      } else {
        if (round === 0) throw new Error('The engine computer is not answering. Is the ignition on?');
        if (Date.now() - heard > s.giveUpMs) throw new Error('The engine computer stopped answering. Is the ignition still on?');
        // Old readings aren't shown as if they were new; re-read them once it's back.
        held = this.has(0x42) ? {} : await s.adapterVoltage();
        fresh = false;
      }
      s.onData({ t: s.clock(), values: this.derive({ ...held, ...pids }), misfires: this.misfires });
    }
  }
}

module.exports = { FullLog, frameCount };
