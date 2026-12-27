// Every request the page can make (src/preload.js lists the other end). To add an
// area: a new file here with register(handle, ctx), then add it to AREAS.
const AREAS = [require('./scan'), require('./coding'), require('./dev'), require('./live'), require('./drives'), require('./history'), require('./report')];

function registerAll(handle, ctx) {
  for (const area of AREAS) area.register(handle, ctx);
}

module.exports = { registerAll };
