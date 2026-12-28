/** Calendar helpers on ISO date strings. All arithmetic is in UTC. */

export const DAY_MS = 86_400_000;

export const toTime = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);
export const addDays = (iso: string, days: number): string =>
  new Date(toTime(iso) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string): number => Math.round((toTime(to) - toTime(from)) / DAY_MS);

/** Monday is 0, as in Python. */
export const weekday = (iso: string): number => (new Date(toTime(iso)).getUTCDay() + 6) % 7;

/** English bank holidays for the years the dataset covers, from the Python `holidays` package. */
export const BANK_HOLIDAYS = new Set([
  "2009-01-01", "2009-04-10", "2009-04-13", "2009-05-04", "2009-05-25", "2009-08-31", "2009-12-25", "2009-12-26", "2009-12-28",
  "2010-01-01", "2010-04-02", "2010-04-05", "2010-05-03", "2010-05-31", "2010-08-30", "2010-12-25", "2010-12-26", "2010-12-27", "2010-12-28",
  "2011-01-01", "2011-01-03", "2011-04-22", "2011-04-25", "2011-04-29", "2011-05-02", "2011-05-30", "2011-08-29", "2011-12-25", "2011-12-26", "2011-12-27",
  "2012-01-01", "2012-01-02",
]);
const EASTER_SUNDAYS = new Set(["2009-04-12", "2010-04-04", "2011-04-24", "2012-04-08"]);

/** Days the shop is known in advance to be closed. Mirrors stockout/features.py. */
export function isClosed(iso: string): boolean {
  const monthDay = iso.slice(5);
  return (
    weekday(iso) === 5 ||
    BANK_HOLIDAYS.has(iso) ||
    EASTER_SUNDAYS.has(iso) ||
    monthDay >= "12-24" ||
    monthDay <= "01-03"
  );
}

const long = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
/** "28 September", for sentences. */
export const longDay = (iso: string): string => long.format(toTime(iso));
