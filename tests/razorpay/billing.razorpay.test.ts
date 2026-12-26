import { describe, expect, test } from "vitest";
import { plans } from "@/billing/plans";
import { billing, Refused } from "@/billing/razorpay";

// What tests/fixtures/razorpay-subscription.json was made from. Never the whole
// answer in an expectation: a failure would print the link to pay at.
describe.skipIf(!billing.ready)("subscriptions at Razorpay", () => {
  test("made, read and cancelled, and cancelling again gives the state", async () => {
    const made = await billing.create();
    let ended = false;
    try {
      expect(made.id).toMatch(/^sub_\w+$/);
      expect(made.status).toBe("created");
      expect(made.currentEnd).toBeNull();
      expect(made.paise).toBe(plans.team.paise);

      const read = await billing.read(made.id);
      expect(read.status).toBe("created");
      expect(read.url === made.url).toBe(true);
      expect(read.paise).toBeNull();

      // No month was paid that it could end with.
      const no = await billing.cancel(made.id, "at_end").catch((e) => e);
      expect(no instanceof Refused).toBe(true);

      expect((await billing.cancel(made.id, "now")).status).toBe("cancelled");
      ended = true;
      // What a second try of a deletion does.
      expect((await billing.cancel(made.id, "now")).status).toBe("cancelled");
      expect((await billing.read(made.id)).status).toBe("cancelled");
    } finally {
      // Something failed above, and that is what the test must tell.
      if (!ended)
        await billing
          .cancel(made.id, "now")
          .catch(() => console.error(`cancel it by hand: ${made.id}`));
    }
  });
});
