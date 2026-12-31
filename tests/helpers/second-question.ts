import { createElement, Fragment } from "react";

type Module = typeof import("@/app/(app)/(settings)/account/ask-once-more");

/**
 * The button for what can't be undone, with what it asks after the first press
 * beside it: a page that is only rendered is never pressed.
 */
export const withSecondQuestion = (real: Module): Module => ({
  AskOnceMore: (props) =>
    createElement(
      Fragment,
      null,
      createElement(real.AskOnceMore, props),
      props.warning,
    ),
});
