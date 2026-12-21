const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const date = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const DAY = 86_400_000;

export const dollars = (cents: number) => money.format(cents / 100);

/** What a person's answer did, as in "Sam approved this". */
export const verbs = {
  approve: "approved",
  change: "changed and approved",
  decline: "declined",
  take_over: "took over",
};
export const day = (d: Date) => date.format(d);

/** Calendar days between the promised and the actual day. Never negative. */
export const daysLate = (due: Date, arrived: Date) =>
  Math.max(0, Math.floor(+arrived / DAY) - Math.floor(+due / DAY));
