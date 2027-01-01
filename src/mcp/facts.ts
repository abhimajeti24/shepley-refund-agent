// What /mcp promises, without imports: the docs pages print it and may not
// reach the database.

export const mcpLimits = {
  /** For one person, over all of their apps. */
  callsPerMinute: 60,
  /** For one workspace, over all apps. On its page a person presses for each. */
  samplesPerDay: 20,
  /** How many of a list go out at once. */
  atOnce: 25,
  /**
   * Apps that Shepley has not read yet. Whoever names one needs no sign-in, and
   * each is kept for a day at least. One that is known already always comes in.
   */
  newAppsFromOneAddress: 20,
  newAppsPerDay: 500,
} as const;

/** Each tool in its order, with the first sentence that an app is told of it. */
export const mcpTools = {
  list_questions: {
    title: "Questions that wait",
    does: `Lists the questions that wait for a person, the oldest first, ${mcpLimits.atOnce} at a time: since when, why Shepley asked and what it would do.`,
  },
  get_question: {
    title: "One question",
    does: "Reads one question that Shepley put to a person: why, what it would do, and in a sample shop what it found.",
  },
  list_cases: {
    title: "Cases",
    does: `Lists the refund cases, the newest first, ${mcpLimits.atOnce} at a time, all of them or those in one state.`,
  },
  get_case: {
    title: "One case",
    does: "Reads one refund case: its state, its steps in short and what became of it.",
  },
  get_policy: {
    title: "Policy and limits",
    does: "Reads the shop's policy and its limits: what Shepley may do alone, and above which amounts a person decides.",
  },
  list_saved_answers: {
    title: "Saved answers",
    does: `Lists the answers that people saved for questions the policy leaves open, the newest first, ${mcpLimits.atOnce} at a time: whether each is in force and how often it was used.`,
  },
  start_sample_case: {
    title: "Start a sample case",
    does: "Starts one of Shepley's made-up refund cases in a sample shop, so that somebody can watch it.",
  },
} as const;
