// Speed, distance and fuel economy text in the user's units. Everything is
// stored and compared in km and km/h; only text shown to people is converted.
const KM_PER_MILE = 1.609344;
const LITRES_PER_GALLON = 4.54609; // UK gallon
const UNITS = ['mph', 'km'];

const num = (v, dp = 0) => v.toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const toMiles = (km) => km / KM_PER_MILE;

const speed = (kmh, units = 'km') => (units === 'mph' ? `${num(toMiles(kmh))} mph` : `${num(kmh)} km/h`);
const distance = (km, units = 'km', dp = 0) => (units === 'mph' ? `${num(toMiles(km), dp)} miles` : `${num(km, dp)} km`);

// Distance and litres -> '38 mpg' (UK gallons) or '7.4 l/100 km'.
function economy(km, litres, units = 'km') {
  if (!(km > 0) || !(litres > 0)) return null;
  return units === 'mph' ? `${num(toMiles(km) / (litres / LITRES_PER_GALLON))} mpg` : `${num((litres / km) * 100, 1)} l/100 km`;
}

module.exports = { KM_PER_MILE, UNITS, num, speed, distance, economy };
