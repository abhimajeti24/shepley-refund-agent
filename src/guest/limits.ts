/**
 * The limits on guest shops. Each lasts `hours`. One address opens `perDay` in
 * a day, and the site holds `open` at once. A shop opens `samples` cases,
 * sample cases and tickets together, keeps `answers` saved answers and
 * `versions` versions of its limits and as many of its policy, and takes
 * `undos` undos.
 */
export const guestLimits = {
  hours: 24,
  perDay: 5,
  open: 100,
  samples: 10,
  answers: 100,
  versions: 50,
  undos: 20,
} as const;

export const closesAt = (createdAt: Date) =>
  new Date(createdAt.getTime() + guestLimits.hours * 3_600_000);
