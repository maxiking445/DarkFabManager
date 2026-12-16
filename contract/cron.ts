// Five-field cron expressions (minute hour day-of-month month day-of-week), shared by the
// scheduler and the UI so both agree on validity, wording and the next execution.

export type Cron = {
  minutes: number[]; hours: number[]; days: number[]; months: number[]; weekdays: number[];
  /** Whether the field starts with `*`; this drives the standard cron day and DST rules. */
  star: { minute: boolean; hour: boolean; day: boolean; weekday: boolean };
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const short = (names: string[]) => names.map(name => name.slice(0, 3).toLowerCase());

function field(text: string, label: string, min: number, max: number, names: string[] = []) {
  const value = (token: string) => {
    const named = names.indexOf(token.toLowerCase());
    const n = named >= 0 ? named + min : /^\d+$/.test(token) ? Number(token) : NaN;
    if (!(n >= min && n <= max)) throw Error(`${label}: "${token}" is not between ${min} and ${max}`);
    return n;
  };
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const match = /^(\*|[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) throw Error(`${label}: "${part}" is not valid`);
    const [, range, stepText] = match;
    const step = stepText === undefined ? 1 : Number(stepText);
    if (step < 1 || step > max) throw Error(`${label}: step "${stepText}" is not between 1 and ${max}`);
    const [from, to] = range === '*' ? [min, max] : range.split('-').map(value);
    // `5/10` means "from 5 to the end, every 10".
    const end = to ?? (stepText === undefined ? from : max);
    if (end < from) throw Error(`${label}: range "${range}" runs backwards`);
    for (let n = from; n <= end; n += step) values.add(n);
  }
  return [...values].sort((a, b) => a - b);
}

/** Parses an expression; throws an Error with a readable reason if it is invalid. */
export function parseCron(expression: string): Cron {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw Error('Use five fields: minute hour day-of-month month day-of-week');
  const [minute, hour, day, month, weekday] = parts;
  const cron: Cron = {
    minutes: field(minute, 'Minute', 0, 59),
    hours: field(hour, 'Hour', 0, 23),
    days: field(day, 'Day of month', 1, 31),
    months: field(month, 'Month', 1, 12, short(MONTHS)),
    // 7 is an alias for Sunday.
    weekdays: [...new Set(field(weekday, 'Day of week', 0, 7, short(WEEKDAYS)).map(n => n % 7))].sort((a, b) => a - b),
    star: { minute: minute.startsWith('*'), hour: hour.startsWith('*'), day: day.startsWith('*'), weekday: weekday.startsWith('*') }
  };
  const eitherDay = !cron.star.day && !cron.star.weekday;
  const longest = Math.max(...cron.months.map(m => new Date(Date.UTC(2024, m, 0)).getUTCDate()));
  if (!eitherDay && cron.days[0] > longest) throw Error('This date never occurs');
  return cron;
}

export function cronError(expression: string): string | null {
  try { parseCron(expression); return null; } catch (error) { return (error as Error).message; }
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Offset of the zone from UTC at an instant, in milliseconds. */
function offset(instant: number, timeZone: string) {
  let format = formatters.get(timeZone);
  if (!format) formatters.set(timeZone, format = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' }));
  const p = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, Number(part.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instant / 1000) * 1000;
}

/** Instants (ascending) at which the zone's clock shows `wall`: none in a DST gap, two in an overlap. */
function instantsOf(wall: number, timeZone: string) {
  const found = new Set<number>();
  for (const shift of [-DAY, DAY]) {
    const instant = wall - offset(wall + shift, timeZone);
    if (instant + offset(instant, timeZone) === wall) found.add(instant);
  }
  return [...found].sort((a, b) => a - b);
}

function dayMatches(cron: Cron, date: Date) {
  if (!cron.months.includes(date.getUTCMonth() + 1)) return false;
  const day = cron.days.includes(date.getUTCDate());
  const weekday = cron.weekdays.includes(date.getUTCDay());
  // Standard cron: if both day fields are restricted, either one is enough.
  return !cron.star.day && !cron.star.weekday ? day || weekday : day && weekday;
}

/**
 * First occurrence strictly after `after`, evaluated on the clock of `timeZone`.
 * Across DST changes this follows Vixie cron: schedules with a `*` minute or hour follow real
 * time, while fixed times run once in a repeated hour and right after a skipped one.
 */
export function nextCron(expression: string, timeZone: string, after: Date): Date | null {
  const cron = parseCron(expression);
  const wildcard = cron.star.minute || cron.star.hour;
  const from = after.getTime();
  const start = Math.floor((from + offset(from, timeZone)) / DAY) * DAY - DAY;
  // Forty years covers the rarest combination (29 February on a given weekday).
  for (let day = start; day < start + 40 * 366 * DAY; day += DAY) {
    if (!dayMatches(cron, new Date(day))) continue;
    const before = offset(day - DAY, timeZone);
    const stable = before === offset(day + 2 * DAY, timeZone);
    let best = Infinity;
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const wall = day + (hour * 60 + minute) * MINUTE;
        let instants = stable ? [wall - before] : instantsOf(wall, timeZone);
        if (!wildcard) {
          let shifted = wall;
          while (!instants.length) instants = instantsOf(shifted += MINUTE, timeZone);
          instants = instants.slice(0, 1);
        }
        for (const instant of instants) if (instant > from && instant < best) best = instant;
        if (stable && best < Infinity) return new Date(best);
      }
    }
    if (best < Infinity) return new Date(best);
  }
  return null;
}

const list = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** Lists numbers, collapsing runs of three or more into "a through b". */
function ranges(values: number[], label: (n: number) => string = String) {
  const parts: string[] = [];
  for (let i = 0; i < values.length;) {
    let j = i;
    while (values[j + 1] === values[j] + 1) j++;
    if (j - i >= 2) parts.push(`${label(values[i])} through ${label(values[j])}`);
    else for (let k = i; k <= j; k++) parts.push(label(values[k]));
    i = j + 1;
  }
  return list(parts);
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (hour: number, minute: number) =>
  `${pad(hour)}:${pad(minute)}${minute === 0 && hour === 12 ? ' (noon)' : minute === 0 && hour === 0 ? ' (midnight)' : ''}`;

/** The step `n` if the values are exactly 0, n, 2n, … and `n` divides the period evenly. */
function evenStep(values: number[], period: number) {
  const step = period / values.length;
  return Number.isInteger(step) && values.every((value, i) => value === i * step) ? step : 0;
}

/** Readable phrase for a valid expression, e.g. "Every Monday at 12:00 (noon)". */
export function describeCron(expression: string): string {
  const cron = parseCron(expression);
  const { minutes, hours, days, months, weekdays, star } = cron;

  const monthDays = days.length < 31 ? `day ${ranges(days)} of the month` : '';
  const weekDays = weekdays.length < 7 ? ranges(weekdays, n => WEEKDAYS[n]) : '';
  const either = !star.day && !star.weekday;
  let date = '';
  if (either && monthDays && weekDays) date = `on ${monthDays} or on ${weekDays}`;
  else if (either) date = '';
  else if (monthDays && weekDays) date = `on ${monthDays} when it is ${weekDays}`;
  else if (monthDays) date = `on ${monthDays}`;
  else if (weekDays) date = `on ${weekDays}`;
  const month = months.length < 12 ? `in ${ranges(months, n => MONTHS[n - 1])}` : '';

  // A few fixed times read best as "Every Monday at 12:00".
  if (minutes.length * hours.length <= 6) {
    const times = `at ${list(hours.flatMap(hour => minutes.map(minute => clock(hour, minute))))}`;
    const lead = !date ? 'Every day' : !monthDays && weekdays.length === 1 ? `Every ${weekDays}` : date.replace(/^on/, 'On');
    return [lead, month, times].filter(Boolean).join(' ');
  }

  const minuteStep = evenStep(minutes, 60);
  const hourStep = evenStep(hours, 24);
  let time: string;
  if (hours.length === 24 && minuteStep) time = minuteStep === 1 ? 'Every minute' : `Every ${minuteStep} minutes`;
  else if (minutes.length === 1 && hours.length === 24) time = `Every hour at minute ${pad(minutes[0])}`;
  else if (minutes.length === 1 && hourStep > 1) time = `Every ${hourStep} hours at minute ${pad(minutes[0])}`;
  else {
    const minutePhrase = minuteStep === 1 ? 'Every minute' : minuteStep ? `Every ${minuteStep} minutes` : `At minute ${ranges(minutes)}`;
    time = hours.length === 24 ? `${minutePhrase} of every hour` : `${minutePhrase} during hour ${ranges(hours, pad)}`;
  }
  return [time, date, month].filter(Boolean).join(' ');
}
