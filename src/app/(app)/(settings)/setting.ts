/** The settings a shop saves in versions, each as a sentence names it. */
export const named = { limits: "limits" } as const;
/** Also the name of its page. */
export type Setting = keyof typeof named;
