/** The most each limit may be set to. The screen and the server read them here. */
export const most = {
  /** For one action, in cents: a slip of the finger is caught. */
  actionCents: 1_000_000,
  /** For the whole shop in a day, in cents. */
  dayCents: 10_000_000,
  /** Actions for one customer. */
  customerActions: 100,
} as const;
