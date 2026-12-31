import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { withWorkspace } from "@/db/client";
import { executions, proposals, shopActions, shopOrders } from "@/db/schema";
import { type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { razorpayProvider } from "@/shop/razorpay";
import { LIVE_KEY } from "./helpers/live-keys";
import { shop } from "./helpers/shop";

// Empty keys: any call to Razorpay would throw, so these prove none is made.
const offline = () => razorpayProvider({ keyId: "", keySecret: "" });

const proposal = (p: Partial<Proposal>): Proposal => ({
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Done.",
  ...p,
});

// The first attempt dies at the executor (a pending row), so the retry looks up first.
const retried = async (p: Proposal, paid = false) => {
  const ws = await shop();
  if (paid)
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ paymentRef: "pay_x" }),
    );
  const { id } = await withWorkspace(ws, (tx) =>
    saveProposal(tx, "case1", p, "agent"),
  );
  await withWorkspace(ws, (tx) =>
    tx.insert(executions).values({
      workspaceId: ws,
      id: "exe_1",
      proposalId: id,
      state: "pending",
    }),
  );
  return { ws, id };
};

describe.concurrent("razorpayProvider never asks Razorpay when it cannot have acted", () => {
  test("a retried reply is done", async () => {
    const { ws, id } = await retried(
      proposal({
        action: "reply_only",
        orderNumber: null,
        lines: [],
        amountCents: null,
      }),
    );
    expect(await execute(ws, id, offline())).toBe("done");
  });

  test("a retried store credit on a paid order is done", async () => {
    const { ws, id } = await retried(
      proposal({ action: "store_credit", lines: [] }),
      true,
    );
    expect(await execute(ws, id, offline())).toBe("done");
  });

  test("a retried store credit on an order without a payment is done", async () => {
    const { ws, id } = await retried(
      proposal({ action: "store_credit", lines: [] }),
    );
    expect(await execute(ws, id, offline())).toBe("done");
  });

  test("a retried refund on an order without a payment is not in doubt: it throws", async () => {
    const { ws, id } = await retried(proposal({}));
    await expect(execute(ws, id, offline())).rejects.toThrow(
      "no Razorpay payment",
    );
    await withWorkspace(ws, async (tx) =>
      expect(await tx.select().from(executions)).toMatchObject([
        { state: "pending" },
      ]),
    );
  });
});

/** Razorpay answering every request with this body; the URLs asked for. */
const answering = (body: unknown) => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return Response.json(body);
  });
  return asked;
};
const faked = () => razorpayProvider({ keyId: "rzp_test_k", keySecret: "s" });
const paidRefund = async (paymentRef: string) => {
  const ws = await shop();
  await withWorkspace(ws, (tx) => tx.update(shopOrders).set({ paymentRef }));
  const { id } = await withWorkspace(ws, (tx) =>
    saveProposal(tx, "case1", proposal({}), "agent"),
  );
  return { ws, id };
};

describe("what razorpayProvider sends and accepts", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("a refund without an id is not recorded as a local one", async () => {
    answering({ items: [] });
    const { ws, id } = await paidRefund("pay_x");
    await expect(execute(ws, id, faked())).rejects.toThrow("no id");
    await withWorkspace(ws, async (tx) =>
      expect(await tx.select().from(shopActions)).toEqual([]),
    );
  });

  test("a payment ref cannot change the path", async () => {
    const asked = answering({ id: "rfnd_1", items: [] });
    const { ws, id } = await paidRefund("pay_x/../y?z");
    await execute(ws, id, faked());
    const { ws: ws2, id: id2 } = await retried(proposal({}), true);
    await withWorkspace(ws2, (tx) =>
      tx.update(shopOrders).set({ paymentRef: "pay_x/../y?z" }),
    );
    await execute(ws2, id2, faked());
    for (const url of asked)
      expect(url).toContain("/payments/pay_x%2F..%2Fy%3Fz/refund");
    expect(asked).toHaveLength(3);
  });

  test("a live key is refused before anything is sent, and not printed", async () => {
    const asked = answering({ id: "rfnd_1", items: [] });
    const { ws, id } = await paidRefund("pay_x");
    const live = razorpayProvider({ keyId: LIVE_KEY, keySecret: "s" });
    const error = await withWorkspace(ws, async (tx) => {
      const [p] = await tx.select().from(proposals).where(eq(proposals.id, id));
      return live.apply(tx, "exe_1", p);
    }).catch((e) => e);
    expect(error.message).toBe("RAZORPAY_KEY_ID is not a test key");
    expect(asked).toEqual([]);
  });

  test.for([
    ["an error", () => new Response("Test Person", { status: 400 })],
    ["no JSON", () => new Response("Test Person")],
  ] as const)("%s as an answer: its body is in no message", async ([
    ,
    answer,
  ]) => {
    vi.stubGlobal("fetch", async () => answer());
    const { ws, id } = await paidRefund("pay_x");
    const errors = await withWorkspace(ws, async (tx) => {
      const [p] = await tx.select().from(proposals).where(eq(proposals.id, id));
      await tx.insert(executions).values({
        workspaceId: ws,
        id: "exe_1",
        proposalId: id,
        state: "pending",
      });
      return [
        await faked()
          .apply(tx, "exe_1", p)
          .catch((e) => e),
        await faked()
          .lookup(tx, "exe_1")
          .catch((e) => e),
      ];
    });
    for (const error of errors) {
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/^Razorpay (refund|lookup) failed: /);
      // JSON.parse quotes the beginning of what it cannot read.
      expect(inspect(error)).not.toContain("Test");
    }
  });

  /** The real fetch, against a server on this computer that sends a refund elsewhere. */
  const sentElsewhere = async (
    lookup: (key: string) => object | null,
    tries = 1,
  ) => {
    const seen: string[] = [];
    let key = "";
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.method === "POST")
        key = (req.headers["x-refund-idempotency"] as string) ?? "";
      const found = req.url?.includes("/refunds?") ? lookup(key) : null;
      if (req.url === "/elsewhere" || found)
        res
          .setHeader("content-type", "application/json")
          .end(JSON.stringify(found ?? { id: "rfnd_wrong", items: [] }));
      else res.writeHead(302, { location: "/elsewhere" }).end();
    });
    await new Promise<void>((ok) => server.listen(0, "localhost", ok));
    const { port } = server.address() as AddressInfo;
    const real = fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
      real(
        url.replace("https://api.razorpay.com", `http://localhost:${port}`),
        init,
      ),
    );
    try {
      const { ws, id } = await paidRefund("pay_x");
      let outcome: unknown;
      for (let i = 0; i < tries; i++)
        outcome = await execute(ws, id, faked()).catch((e) => e);
      const shown = await withWorkspace(ws, async (tx) => ({
        states: (await tx.select().from(executions)).map((e) => e.state),
        refs: (await tx.select().from(executions)).map((e) => e.providerRef),
      }));
      return { outcome, seen, ...shown };
    } finally {
      server.closeAllConnections();
      server.close();
    }
  };
  const asked = [
    "POST /v1/payments/pay_x/refund",
    "GET /v1/payments/pay_x/refunds?count=100",
  ];

  test("a refund that is sent elsewhere may have gone out: it is in doubt", async () => {
    expect(await sentElsewhere(() => null)).toEqual({
      outcome: "in_doubt",
      seen: asked,
      states: ["in_doubt"],
      refs: [null],
    });
  });

  test("where Razorpay then shows the refund, it is done", async () => {
    const shows = (key: string) => ({
      items: [{ id: "rfnd_1", notes: { execution_id: key } }],
    });
    expect(await sentElsewhere(shows)).toEqual({
      outcome: "done",
      seen: asked,
      states: ["done"],
      refs: ["rfnd_1"],
    });
  });

  test("where Razorpay then shows none, it stays open and the next try looks first", async () => {
    /** The key of the last refund that was sent, at each look for it. */
    const keys: string[] = [];
    const { outcome, seen, states } = await sentElsewhere((key) => {
      keys.push(key);
      return { items: [] };
    }, 2);
    expect(outcome).toBeInstanceOf(Error);
    const [refund, look] = asked;
    expect(seen).toEqual([refund, look, look, refund, look]);
    expect(keys).toEqual(Array(3).fill(expect.stringMatching(/^exe_/)));
    expect(new Set(keys).size).toBe(1);
    expect(states).toEqual(["pending"]);
  });
});
