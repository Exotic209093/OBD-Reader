// A made-up GPX track for a recorded drive, for tests and screenshots: drives
// the recording's own speed round a winding loop. NOT a real journey.
//   ahead: ms the phone's clock is ahead of the car log's
//   speeds: write <speed>, as some phone apps do
//   every: ms between points; lead: seconds of standing still before and after
function demoGpx(samples, { ahead = 0, speeds = false, every = 1000, lead = 20, lat = 52.0786, lon = -1.0169 } = {}) {
  const t0 = samples[0].t;
  const end = samples.at(-1).t;
  const points = [];
  let heading = 0.4;
  let i = 0;
  let last = t0 - lead * 1000;
  for (let t = last; t <= end + lead * 1000; t += every) {
    while (i < samples.length - 1 && samples[i + 1].t <= t) i++;
    const kmh = t < t0 || t > end ? 0 : samples[i].values.speed || 0;
    const metres = (kmh / 3600) * (t - last);
    last = t;
    heading += (metres / 90) * (0.55 + Math.sin(points.length / 9));
    lat += (metres * Math.cos(heading)) / 111320;
    lon += (metres * Math.sin(heading)) / (111320 * Math.cos((lat * Math.PI) / 180));
    points.push(`<trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"><ele>100</ele><time>${new Date(t + ahead).toISOString()}</time>${speeds ? `<speed>${(kmh / 3.6).toFixed(2)}</speed>` : ''}</trkpt>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="demo" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Demo</name><trkseg>\n${points.join('\n')}\n</trkseg></trk></gpx>\n`;
}

module.exports = { demoGpx };
