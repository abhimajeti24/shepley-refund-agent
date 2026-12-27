/**
 * What the app itself wrote to the log. A run that an earlier test left behind
 * can still fail during this one, when its shop is gone, and then the workflow
 * library writes about it here too.
 */
export const said = (log: { mock: { calls: unknown[][] } }) =>
  log.mock.calls.filter(([line]) => !String(line).startsWith("[workflow-sdk]"));
