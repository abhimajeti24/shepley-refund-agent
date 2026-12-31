/** The only place with the numbers of the plans: cases a month, and paise a month. */
export const plans = {
  sandbox: { name: "Sandbox", cases: 50, paise: 0 },
  team: { name: "Team", cases: 250, paise: 399_900 },
} as const;

/** Who gets it once payments are real, as `noStoreForTeam` decides it. */
export const teamIsFor = "Team is for a shop with a connected Shopify store.";

export type PlanName = keyof typeof plans;
