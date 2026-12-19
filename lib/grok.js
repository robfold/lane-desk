'use strict';

// The limit panel reports usage, whereas Lane Desk shows the balance.
const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const FRESH_MS = 5 * 60_000;

function parseReading(line, now) {
  const fields = String(line).trim().match(/^(Weekly|Monthly)\t([A-Za-z0-9 .+_-]{1,64})\t(\d{1,3}(?:\.\d+)?)\t([A-Za-z]+) (\d{1,2}), (\d{1,2}):(\d{2})$/);
  if (!fields) return null;
  const [, period, plan, value, month, day, hour, minute] = fields;
  const used = Number(value);
  const m = MONTHS.indexOf(month);
  if (!plan.trim() || used > 100 || m < 0 || +hour > 23 || +minute > 59) return null;
  // The CLI prints local time without a year. Only accept the next plausible reset.
  const year = new Date(now).getFullYear();
  for (const y of [year, year + 1]) {
    const date = new Date(y, m, +day, +hour, +minute);
    const until = date.getTime() - now;
    if (date.getMonth() !== m || date.getDate() !== +day || until <= 0 || until > (period === 'Weekly' ? 8 : 32) * 86400000) continue;
    return { period, plan: plan.trim(), remaining: Math.round((100 - used) * 100) / 100, used, resetAt: date.getTime(), sampledAt: now };
  }
  return null;
}

// Coalesce simultaneous requests from multiple windows. No polling process or persistent account data.
function reader(probe, clock = Date.now) {
  let last = null;
  let pending = null;
  return (force = false) => {
    if (pending) return pending;
    const now = clock();
    const ttl = force ? 10_000 : FRESH_MS;
    if (last && now >= last.sampledAt && now - last.sampledAt < ttl && (!last.resetAt || last.resetAt > now)) return Promise.resolve(last);
    pending = Promise.resolve().then(probe).catch(() => null).then((result) => {
      last = result || { error: 'unavailable', sampledAt: clock() };
      return last;
    }).finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { parseReading, reader, FRESH_MS };
