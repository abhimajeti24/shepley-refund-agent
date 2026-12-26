/** The only place with the numbers of the plans: cases a month, and paise a month. */
export const plans = {
  sandbox: { name: "Sandbox", cases: 50, paise: 0 },
  team: { name: "Team", cases: 250, paise: 399_900 },
} as const;

export type PlanName = keyof typeof plans;
