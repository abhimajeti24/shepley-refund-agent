/** What one press gives a visitor, and for how long. */
export const guestLimits = {
  hours: 24,
  perDay: 5,
  open: 100,
  samples: 20,
  answers: 100,
} as const;

export const closesAt = (createdAt: Date) =>
  new Date(createdAt.getTime() + guestLimits.hours * 3_600_000);
