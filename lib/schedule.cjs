/** Finds publish times such as 06:00 every day in a given timezone. */
const HOUR = 3600e3;

const partsIn = (date, timeZone) => Object.fromEntries(
  new Intl.DateTimeFormat('en-CA', {timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'})
    .formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]),
);
const wall = (date, tz) => { const p = partsIn(date, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second); };
const dayOf = (date, tz) => { const p = partsIn(date, tz); return Date.UTC(p.year, p.month - 1, p.day) / (24 * HOUR); };

/** local day number + "06:00" -> the real moment (checked twice, for clock changes) */
const moment = (day, time, tz) => {
  const [h, m] = time.split(':').map(Number);
  const want = day * 24 * HOUR + h * HOUR + m * 60e3;
  let t = want;
  for (let i = 0; i < 2; i++) t += want - wall(new Date(t), tz);
  return new Date(t);
};

/** the next free slot after `last` and at least minHoursAhead from now */
const nextSlot = (s, last, now = new Date()) => {
  const earliest = now.getTime() + s.minHoursAhead * HOUR;
  const lastDay = last ? dayOf(last, s.timezone) : null;
  const times = [...s.times].sort();
  for (let day = Math.max(dayOf(new Date(earliest), s.timezone), lastDay ?? 0); ; day++) {
    if (lastDay !== null && day !== lastDay && day - lastDay < s.everyDays) continue;
    for (const time of times) {
      const t = moment(day, time, s.timezone);
      if (t.getTime() >= earliest && (!last || t > last)) return t;
    }
  }
};

const show = (date, tz) => new Intl.DateTimeFormat('en-GB', {timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit'}).format(date);

module.exports = {nextSlot, show};
