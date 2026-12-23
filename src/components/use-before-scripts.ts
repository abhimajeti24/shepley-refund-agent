import { useSyncExternalStore } from "react";

const never = () => () => {};

/**
 * True until scripts run. A button that needs them is off till then: pressed
 * early, a form is sent by the browser itself, and what was typed lands in the
 * address and so in the host's logs.
 */
export const useBeforeScripts = () =>
  useSyncExternalStore(
    never,
    () => false,
    () => true,
  );
