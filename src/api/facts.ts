// What the API promises, without imports: the docs pages print it and may not
// reach the database.

/** How much one ticket may hold, in characters, and its request in bytes. */
export const ticketLimits = {
  from: 254,
  subject: 200,
  message: 10_000,
  idempotencyKey: 200,
  bodyBytes: 65_536,
} as const;

export const keyLimits = {
  active: 10,
  guestActive: 1,
  guestEver: 20,
  perMinute: 60,
  name: 60,
  /** How much of a key's start is kept, to tell one from another. */
  prefix: 12,
} as const;

export const caseStates = [
  "working",
  "waiting",
  "executing",
  "in_doubt",
  "closed",
  "taken_over",
] as const;

/** Every error an answer can carry, with its status and its usual sentence. */
export const apiErrors = {
  bad_request: {
    status: 400,
    message: "The request is not in the form this address takes.",
  },
  idempotency_key_missing: {
    status: 400,
    message: "Send an Idempotency-Key header of 1 to 200 printable characters.",
  },
  bad_key: { status: 401, message: "The key is missing or not valid." },
  shop_full: {
    status: 403,
    message: "This shop has had all the cases a guest may open.",
  },
  plan_full: {
    status: 403,
    message:
      "The cases closed this month and those open now fill this workspace's plan. New tickets are taken again from the first day of the next month, in UTC, if the open ones leave room.",
  },
  not_found: { status: 404, message: "No ticket sent with a key has this id." },
  not_ready: {
    status: 409,
    message:
      "This workspace takes no tickets at the moment. The Orders page lists what is missing, and an admin does that.",
  },
  key_reused: {
    status: 409,
    message: "This Idempotency-Key was sent before with another ticket.",
  },
  too_large: { status: 413, message: "The body is larger than 64 KB." },
  too_many_requests: {
    status: 429,
    message: "Too many requests. Wait as long as Retry-After says.",
  },
  internal: {
    status: 500,
    message: "Something went wrong here. Send the same request again.",
  },
} as const;

export type ApiErrorCode = keyof typeof apiErrors;
