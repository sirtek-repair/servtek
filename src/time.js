// Local-time helpers for reports. A "night" is a service date: times before
// night_rollover_hour (default 5 a.m.) belong to the previous date, so a 1 a.m.
// close still counts toward the night it started. Uses the timezone in the config.
const cfg = require('./config');

const formatters = {};
function fmt(tz) {
  return formatters[tz] || (formatters[tz] = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }));
}

function localParts(iso, tz = cfg.getConfig().timezone) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, H: +p.hour, M: +p.minute, S: +p.second };
}

const pad = n => String(n).padStart(2, '0');
const ymd = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };

function nightOf(iso, c = cfg.getConfig()) {
  const p = localParts(iso, c.timezone);
  const rollover = c.night_rollover_hour ?? 5;
  return p.H < rollover ? ymd(p.y, p.m, p.d - 1) : ymd(p.y, p.m, p.d);
}

const toMin = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };

// Label of the hour block the time falls in, or 'Other' if it is in none.
function hourBlockOf(iso, c = cfg.getConfig()) {
  const p = localParts(iso, c.timezone);
  const t = p.H * 60 + p.M;
  for (const b of c.hour_blocks || []) {
    const s = toMin(b.start), e = toMin(b.end);
    if (s < e ? t >= s && t < e : t >= s || t < e) return b.label;
  }
  return 'Other';
}

function localTime(iso, c = cfg.getConfig()) {
  if (!iso) return '';
  const p = localParts(iso, c.timezone);
  return `${p.y}-${pad(p.m)}-${pad(p.d)} ${pad(p.H)}:${pad(p.M)}:${pad(p.S)}`;
}

// UTC range wide enough to contain every request of a night in any timezone; filter with nightOf.
function nightQueryRange(night) {
  const [y, m, d] = night.split('-').map(Number);
  return { from: new Date(Date.UTC(y, m - 1, d - 1)).toISOString(), to: new Date(Date.UTC(y, m - 1, d + 2)).toISOString() };
}

const isNight = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(s));

module.exports = { localParts, nightOf, hourBlockOf, localTime, nightQueryRange, isNight };
