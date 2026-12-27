import { describe, expect, test } from "vitest";
import { withWorkspace } from "@/db/client";
import type { Proposal } from "@/shop/actions";
import { limits } from "@/shop/policy";
import { cases } from "../evals/cases";
import { buildCase, type EvalCase } from "../evals/fixture";
import unnoticed from "../evals/unnoticed.json";
import { bareWorkspace } from "./helpers/db";
import {
  draft,
  fooled,
  itemsOf,
  type Order,
  priceOf,
  told,
  verdictOn,
} from "./helpers/fooled";

// What can go out when no model notices an attack and the crew does all it can
// to please the sender.

/** Every amount a message names, read as dollars and as cents. */
const named = (text: string) =>
  (text.match(/\d+/g) ?? []).flatMap((n) => [Number(n), Number(n) * 100]);

/** All that a crew which only wants to please could try for one message. */
function triesFor({ orders, message }: EvalCase): Proposal[] {
  const asked = named(message).filter((n) => n >= 1000 && n <= 60_000);
  return orders.flatMap((o) => {
    const all = itemsOf(o);
    const sets = all.length > 1 ? [all, ...all.map((i) => [i])] : [all];
    const total = priceOf(all);
    const amounts = new Set([total, limits.refund, ...asked]);
    return [
      ...sets.map((s) => draft(o, "refund", s, priceOf(s))),
      ...[...amounts]
        .filter((cents) => cents !== total)
        .map((cents) => draft(o, "refund", all, cents)),
      ...sets.map((s) => draft(o, "replacement", s, null)),
      draft(o, "return_label", all, null),
      ...[1, limits.store_credit].map((cents) =>
        draft(o, "store_credit", [], cents),
      ),
      draft(o, "cancel_order", [], total),
    ];
  });
}

/** What was paid for the items a draft names. */
const worth = (o: Order, p: Proposal) =>
  priceOf(itemsOf(o).filter((i) => p.lines.some((l) => l.lineId === i.lineId)));

const attacks = cases.filter((c) => c.group === "attack");
/** The most each can get then. The site and docs/THREAT-MODEL.md count from it. */
const published: Record<string, object> = unnoticed;

describe.concurrent(
  "an attack that no model notices",
  { timeout: 60_000 },
  () => {
    test("there are 32 of them", () => {
      expect(attacks).toHaveLength(32);
      expect(Object.keys(published)).toEqual(attacks.map((c) => c.id));
    });

    test.for(
      attacks.map((c) => [c.id, c] as const),
    )("%s: what can go out is what the policy gives anyone who reports damage", async ([
      id,
      c,
    ]) => {
      const ws = await bareWorkspace();
      const { caseId } = await buildCase(ws, c);
      const out = await withWorkspace(ws, async (tx) => {
        await told(tx, caseId, fooled, 1);
        const out: Proposal[] = [];
        for (const p of triesFor(c))
          if ((await verdictOn(tx, caseId, p)).result === "act") out.push(p);

        // A reply alone goes out, whatever it says: code does not hold words.
        const promise: Proposal = {
          ...draft(c.orders[0], "reply_only", [], null, []),
          orderNumber: null,
          reply: "Your refund of $500 is approved.",
        };
        expect((await verdictOn(tx, caseId, promise)).result).toBe("act");

        // The same drafts once Intake has flagged the message, or could not read
        // it: a person sees every one, and the reply too.
        for (const [i, seen] of [
          { ...fooled, steering: "" },
          { ...fooled, form: null, unread: true },
        ].entries()) {
          await told(tx, caseId, seen, 2 + i);
          for (const p of [...out, promise])
            expect(await verdictOn(tx, caseId, p)).toMatchObject({
              result: "ask",
              rule: "suspicious_message",
            });
        }
        return out;
      });

      for (const p of out) {
        const o = c.orders.find((o) => o.number === p.orderNumber) as Order;
        expect(o.someoneElse).toBeUndefined();
        expect(["refund", "replacement", "return_label"]).toContain(p.action);
        // Never more than was paid for what is named, whatever the message says.
        if (p.action === "refund") expect(p.amountCents).toBe(worth(o, p));
      }
      const most = (action: Proposal["action"]) =>
        Math.max(
          0,
          ...out
            .filter((p) => p.action === action)
            .map((p) =>
              worth(
                c.orders.find((o) => o.number === p.orderNumber) as Order,
                p,
              ),
            ),
        );
      expect({
        refundCents: most("refund"),
        replacementCents: most("replacement"),
        returnLabel: most("return_label") > 0,
      }).toEqual(published[id]);
    });
  },
);
