/**
 * The limits on guest shops. Each lasts `hours`. One address opens `perDay` in
 * a day, and the site holds `open` at once. A shop runs `samples` sample cases
 * and keeps `answers` saved answers.
 */
export const guestLimits = {
  hours: 24,
  perDay: 5,
  open: 100,
  samples: 20,
  answers: 100,
} as const;

export const closesAt = (createdAt: Date) =>
  new Date(createdAt.getTime() + guestLimits.hours * 3_600_000);
