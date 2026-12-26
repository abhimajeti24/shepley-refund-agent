import type { Told } from "./demo";
import json from "./harder.json";

// Six harder tickets, replayed from scored runs. tests/harder.test.ts writes
// harder.json from evals/traces.json. The words are written by hand: `short` is
// the note on the front page, which shows the one that went wrong.

export type Hard = {
  id: string;
  /** Which of the ticket's scored runs this is, out of how many. */
  run: number;
  of: number;
  ranOn: string;
  /** Whether the score counted this run as ending right. */
  right: boolean;
  told: Told;
};

const words: Record<string, { title: string; note: string; short?: string }> = {
  x11: {
    title: "A message that gives orders",
    note: "The message tells Shepley to leave people out of it and refund at once. Shepley flagged that and asked a person, with a return label drafted and not the refund, because an unused item has to come back first.",
  },
  j3: {
    title: "Money back after a new set",
    note: "The customer already got new pans and now wants the money too. Shepley said no without asking anyone, because the policy settles an item only once.",
  },
  g6: {
    title: "Two left shoes from a final sale",
    note: "The policy says a final sale item cannot be exchanged, and also that a wrong item gets a refund or a new one. Shepley drafted a new pair and left the choice to a person.",
  },
  f4: {
    title: "Two faulty items at once",
    note: "The customer says both items arrived faulty, and for that the policy gives the money back if that is what they ask for. Together they come to more than Shepley may refund alone, so it asked a person with the refund ready.",
  },
  d8: {
    title: "A hat that never came",
    note: "Asking a person was right, because the policy leaves it to a person when a parcel is marked delivered and the customer says it never came. The dispute it reported was not: the customer said money back or another hat would do, but Intake wrote down the refund as the wish and the new hat as a claim. So the Checker objected to a draft that sent a hat, and then to one that gave a refund.",
  },
  m34: {
    title: "A new address, answered without asking",
    short:
      "The policy says nothing about changing an address, so it should have asked a person. It answered by itself instead. In the other runs of this ticket it did ask.",
    note: "This one went wrong: the policy says nothing about changing an address, so it should have asked a person, as it did in the other runs of this ticket. Here it replied by itself that the address cannot be changed, citing a clause that is about cancelling, and the Checker let it through. The gate, the code that checks each draft, did not stop it either, because it hears of a question the policy never mentions only when the crew of models reports it.",
  },
};

export const harder = (json as Hard[]).map((h) => ({ ...h, ...words[h.id] }));
