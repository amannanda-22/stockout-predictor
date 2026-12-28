const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat("en-GB", { notation: "compact", maximumFractionDigits: 1 });
const pounds = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 });
const pence = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });

export const count = (value: number) => whole.format(value);
export const short = (value: number) => (Math.abs(value) < 10_000 ? whole.format(value) : compact.format(value));
export const money = (value: number) => (Math.abs(value) < 100_000 ? pounds.format(value) : `£${compact.format(value)}`);
export const price = (value: number) => pence.format(value);
export const decimal = (value: number, digits = 1) => value.toLocaleString("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const percent = (value: number, digits = 0) => `${decimal(value * 100, digits)}%`;
/** Probabilities are never shown as a certain 0% or 100%. */
export const chance = (value: number) => (value > 0.99 ? "over 99%" : value < 0.01 ? "under 1%" : percent(value));
export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

const formatter = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
  return (iso: string) => f.format(new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso));
};
export const day = formatter({ day: "numeric", month: "short" });
export const fullDay = formatter({ day: "numeric", month: "short", year: "numeric" });
export const weekdayDay = formatter({ weekday: "short", day: "numeric", month: "short" });
export const month = formatter({ month: "short", year: "2-digit" });
/** Pipeline and approval times are real clock times, shown in the visitor's time zone. */
export const moment = (stamp: string) =>
  new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(stamp) ? stamp : `${stamp.replace(" ", "T")}Z`).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
