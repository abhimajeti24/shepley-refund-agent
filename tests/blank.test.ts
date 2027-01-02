import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { addEvent } from "@/agent/cases";
import { openAsk } from "@/asks/asks";
import { usage } from "@/billing/usage";
import { type Tx, withWorkspace } from "@/db/client";
import { asks, caseEvents, cases, decisions, shopCustomers } from "@/db/schema";
import { saveProposal } from "@/shop/actions";
import {
  caseOf,
  daysAgo,
  hoursAgo,
  placesOf,
  put,
  rowsIn,
  someone,
  workspaceWith,
} from "./helpers/customer";
import { owner } from "./helpers/db";
import { ownDatabase } from "./helpers/own-database";

/** Calls the function as the app does: with its own role, in this workspace. */
async function blankAt(url: string, workspaceId: string | null, id: string) {
  const app = new pg.Client({ connectionString: url });
  await app.connect();
  try {
    await app.query("begin");
    if (workspaceId)
      await app.query("select set_config('app.workspace_id', $1, true)", [
        workspaceId,
      ]);
    const { rows } = await app.query("select blank_case($1) as done", [id]);
    await app.query("commit");
    return rows[0].done as boolean;
  } finally {
    await app.end();
  }
}
const blank = (workspaceId: string | null, id = "case1") =>
  blankAt(process.env.DATABASE_URL as string, workspaceId, id);
/** The innermost reason, as the database gives it. */
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => "nothing was refused",
    (e) => String((e.cause ?? e).message),
  );
const connected = {};
const MINUTE = 1 / (24 * 60);

/** A refund that the shop made itself in Shopify: a copy stores it without a case. */
const byTheShop = (db: pg.Pool, ws: string, order: string) =>
  put(db, "shop_actions", {
    workspace_id: ws,
    id: `refund-${order}`,
    order_id: order,
    kind: "refund",
    amount_cents: 500,
    lines: "[]",
  });

/** Every place in the database that has something of a customer. */
const places = [
  "asks.found",
  "asks.open",
  "asks.question",
  "asks.would_do",
  "case_events.data",
  "cases.ask",
  "cases.from_email",
  "cases.idempotency_key",
  "cases.message",
  "cases.replay",
  "cases.reply",
  "cases.subject",
  "decisions.reason",
  "proposals.clauses",
  "proposals.reply",
  "shop_customers.email",
  "shop_customers.name",
  "shop_products.name",
  "shop_products.sku",
];

describe.each([
  ["may pass over row-level security", false],
  ["is no superuser, and may not", true],
])("where the owner of the tables %s", (_, weakOwner) => {
  let own: Awaited<ReturnType<typeof ownDatabase>> | undefined;
  let db: pg.Pool = owner;
  let url = process.env.DATABASE_URL as string;
  beforeAll(async () => {
    if (!weakOwner) return;
    own = await ownDatabase({ weakOwner });
    url = own.urls.DATABASE_URL;
    db = new pg.Pool({ connectionString: own.urls.DATABASE_URL_OWNER, max: 2 });
  }, 60_000);
  afterAll(async () => {
    if (db !== owner) await db.end();
    await own?.drop();
  });

  test("that is who the function works as", async () => {
    const { rows } = await db.query(
      `select r.rolname name, r.rolsuper or r.rolbypassrls passes,
         (select count(*)::int from pg_class c
          where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
            and (c.relowner <> p.proowner or not c.relforcerowsecurity)) others
       from pg_proc p join pg_roles r on r.oid = p.proowner
       where p.proname = 'blank_case'`,
    );
    expect(rows).toEqual([
      {
        name: own?.role ?? expect.any(String),
        passes: !weakOwner,
        others: 0,
      },
    ]);
  });

  test("nothing of a customer is left in any column of any table, and the rest is", async () => {
    const who = someone();
    const ws = await workspaceWith(db, connected);
    await caseOf(db, ws, who);
    await byTheShop(db, ws, "o1008");
    expect(await placesOf(db, who)).toEqual(places);
    const before = await rowsIn(db, ws);

    expect(await blankAt(url, ws, "case1")).toBe(true);
    expect(await placesOf(db, who)).toEqual([]);
    const after = await rowsIn(db, ws);
    const only = (table: string) => {
      const [row, ...more] = before[table];
      expect(more).toEqual([]);
      return row;
    };
    const { reason: _, ...decided } = before.case_events[3].data as Record<
      string,
      unknown
    >;
    expect(after).toEqual({
      ...before,
      cases: [
        {
          ...only("cases"),
          from_email: "",
          subject: "",
          message: "",
          reply: null,
          ask: null,
          replay: null,
          idempotency_key: null,
          blanked_at: expect.stringMatching(/^\d{4}-/),
        },
      ],
      case_events: before.case_events.map((e, i) => ({
        ...e,
        data: [{}, {}, {}, decided, e.data][i],
      })),
      proposals: [
        {
          ...only("proposals"),
          reply: "",
          clauses: ["4.1"],
        },
      ],
      asks: [
        { ...only("asks"), question: "", would_do: "", found: [], open: null },
      ],
      decisions: [{ ...only("decisions"), reason: null }],
      shop_customers: [
        { ...only("shop_customers"), name: "", email: "", copied_at: null },
      ],
      // Something was done on the first one.
      shop_orders: [before.shop_orders[0]],
      shop_order_lines: before.shop_order_lines.slice(0, 2),
      shop_products: before.shop_products.map((p) =>
        String(p.id).startsWith("line-")
          ? { ...p, name: "An item whose name was deleted", sku: null }
          : p,
      ),
      shop_shipments: [before.shop_shipments[0]],
      shop_actions: before.shop_actions.filter((a) => a.case_id),
    });
    expect(before.shop_orders).toHaveLength(2);

    // Nothing is left to do, and the day of it stays.
    expect(await blankAt(url, ws, "case1")).toBe(false);
    expect(await rowsIn(db, ws)).toEqual(after);
  });

  // Days, and no dates: these rows are made when the file is read, and the tests
  // before them can take longer than the minute.
  test.each<
    [string, number, { removed_at?: number; lost_at?: number } | null, boolean]
  >([
    ["90 days ago, but for a minute", 90 - MINUTE, {}, false],
    ["90 days and a minute ago", 90 + MINUTE, {}, true],
    ["a year ago in a sample shop", 365, null, false],
    [
      "now, of a store removed 48 hours ago, but for a minute",
      0,
      { removed_at: 2 - MINUTE },
      false,
    ],
    [
      "now, of a store removed 48 hours and a minute ago",
      0,
      { removed_at: 2 + MINUTE },
      true,
    ],
    [
      "now, of a store lost 30 days ago, but for a minute",
      0,
      { lost_at: 30 - MINUTE },
      false,
    ],
    [
      "now, of a store lost 30 days and a minute ago",
      0,
      { lost_at: 30 + MINUTE },
      true,
    ],
  ])("a case closed %s", async (_, days, store, may) => {
    const who = someone();
    const since = Object.entries(store ?? {}).map(([at, n]) => [
      at,
      daysAgo(n),
    ]);
    const ws = await workspaceWith(db, store && Object.fromEntries(since));
    await caseOf(db, ws, who, { at: daysAgo(days) });
    const before = await rowsIn(db, ws);
    expect(await blankAt(url, ws, "case1")).toBe(may);
    if (may) expect(await placesOf(db, who)).toEqual([]);
    else expect(await rowsIn(db, ws)).toEqual(before);
  });

  test.each([
    ["it was opened", "update cases set created_at"],
    ["an event came", "update case_events set created_at"],
    ["a question was asked", "update asks set created_at"],
    ["it was answered", "update decisions set created_at"],
    ["an action began", "update executions set created_at"],
    ["an action ended", "update executions set updated_at"],
  ])("the last thing in a case was that %s: it counts from there", async (_, set) => {
    const ws = await workspaceWith(db, connected);
    await caseOf(db, ws, someone(), { at: daysAgo(300) });
    const last = (at: Date) =>
      db.query(
        `${set} = $2 where workspace_id = $1 ${set.includes("case_events") ? "and seq = 2" : ""}`,
        [ws, at],
      );
    await last(daysAgo(90 - MINUTE));
    expect(await blankAt(url, ws, "case1")).toBe(false);
    await last(daysAgo(90 + MINUTE));
    expect(await blankAt(url, ws, "case1")).toBe(true);
  });

  test("another workspace's case is not found, and one of the same id there stays as it is", async () => {
    const [who, other] = [someone(), someone()];
    const ws = await workspaceWith(db, connected);
    const theirs = await workspaceWith(db, { removed_at: daysAgo(9) });
    await caseOf(db, ws, who);
    for (const id of ["case1", "case2"])
      await caseOf(db, theirs, other, { id });
    const before = await rowsIn(db, theirs);
    expect(await blankAt(url, ws, "case2")).toBe(false);
    expect(await blankAt(url, null, "case1")).toBe(false);
    expect(await blankAt(url, "", "case1")).toBe(false);
    expect(await placesOf(db, who)).toEqual(places);
    expect(await blankAt(url, ws, "case1")).toBe(true);
    expect(await placesOf(db, who)).toEqual([]);
    expect(await rowsIn(db, theirs)).toEqual(before);
  });
});

describe("a column added later", () => {
  /** What holds nothing of a customer, though it is a text or JSON. */
  const without = {
    answer_uses: ["answer_id", "case_id", "facts", "proposal_id"],
    ask_mails: ["ask_id", "kind", "user_id"],
    asks: ["case_id", "facts", "id", "proposal_id", "rule"],
    case_events: ["case_id", "kind"],
    cases: ["agent_version", "customer_id", "id", "run_id", "state"],
    decisions: ["ask_id", "choice", "proposal_hash", "proposal_id", "user_id"],
    executions: ["id", "proposal_id", "provider_ref", "state"],
    misfits: ["case_id", "reason"],
    // Of `lines`: a draft is only stored with items of the order. The test is in
    // actions.test.ts.
    proposals: ["action", "author", "case_id", "hash", "id", "lines"],
    shop_actions: [
      "case_id",
      "execution_id",
      "id",
      "kind",
      "lines",
      "order_id",
      "same_as",
    ],
    shop_customers: ["id"],
    shop_order_lines: ["id", "order_id", "product_id"],
    shop_orders: [
      "card_last4",
      "customer_id",
      "id",
      "misfit",
      "payment_ref",
      "status",
    ],
    // The type of a product at Shopify. A line typed by hand has none.
    shop_products: ["category", "id"],
    shop_shipments: ["carrier", "id", "order_id"],
  };
  /** What is about the shop and those who work there. */
  const ofTheShop = [
    "ai_months",
    "answers",
    "limits",
    "policy_versions",
    "stores",
    "workspace_settings",
  ];

  // A new one, or a new table, fails here until somebody has said what it holds.
  // Something of a customer: blank it, and put it into tests/helpers/customer.ts.
  test("is either blanked or known to hold nothing of a customer", async () => {
    const { rows } = await owner.query<{ place: string }>(
      `select table_name || '.' || column_name place
       from information_schema.columns
       where table_schema = 'public' and table_name <> all ($1)
         and column_name <> 'workspace_id'
         and data_type not in ('integer', 'boolean', 'timestamp with time zone')`,
      [ofTheShop],
    );
    expect(rows.map((r) => r.place).sort()).toEqual(
      [
        ...places,
        ...Object.entries(without).flatMap(([table, columns]) =>
          columns.map((column) => `${table}.${column}`),
        ),
      ].sort(),
    );
  });
});

describe("the last thing that happened in a case", () => {
  test("what happened in another case of the shop does not count", async () => {
    const ws = await workspaceWith(owner, connected);
    const who = someone();
    await caseOf(owner, ws, who);
    await caseOf(owner, ws, someone(), {
      id: "case2",
      at: new Date(),
      customer: null,
      orders: [],
    });
    expect(await blank(ws)).toBe(true);
    expect(await placesOf(owner, who)).toEqual([]);
  });
});

describe("a case that has not ended", () => {
  test.each([
    "waiting",
    "working",
    "executing",
    "in_doubt",
  ] as const)("%s for a year: it stays as it is, until its store has left", async (state) => {
    const ws = await workspaceWith(owner, connected);
    const who = someone();
    await caseOf(owner, ws, who, { state: state as never, at: daysAgo(365) });
    const before = await rowsIn(owner, ws);
    expect(await blank(ws)).toBe(false);
    expect(await rowsIn(owner, ws)).toEqual(before);
    await owner.query(
      "update stores set removed_at = $2 where workspace_id = $1",
      [ws, hoursAgo(49)],
    );
    expect(await blank(ws)).toBe(true);
    expect(await placesOf(owner, who)).toEqual([]);
  });

  test("one that a person took over ends as a closed one does", async () => {
    const ws = await workspaceWith(owner, connected);
    await caseOf(owner, ws, someone(), { state: "taken_over" });
    await caseOf(owner, ws, someone(), {
      id: "case2",
      state: "taken_over",
      at: daysAgo(89),
    });
    expect([await blank(ws), await blank(ws, "case2")]).toEqual([true, false]);
  });

  test("a store that was connected again has not left", async () => {
    const ws = await workspaceWith(owner, { removed_at: daysAgo(9) });
    await caseOf(owner, ws, someone(), { at: new Date() });
    await owner.query(
      "update stores set removed_at = null, connected_at = now() where workspace_id = $1",
      [ws],
    );
    expect(await blank(ws)).toBe(false);
  });
});

describe("the customer of several cases", () => {
  test("keeps their name and orders until the last one is blanked", async () => {
    const ws = await workspaceWith(owner, connected);
    const who = someone();
    await caseOf(owner, ws, who);
    await caseOf(owner, ws, who, {
      id: "case2",
      state: "waiting",
      orders: [],
    });
    const before = await rowsIn(owner, ws);
    expect(await blank(ws)).toBe(true);
    const after = await rowsIn(owner, ws);
    for (const table of [
      "shop_customers",
      "shop_orders",
      "shop_order_lines",
      "shop_shipments",
    ])
      expect(after[table]).toEqual(before[table]);
    for (const table of [
      "cases",
      "asks",
      "decisions",
      "proposals",
      "case_events",
    ])
      expect(
        after[table].filter((r) => /case2/.test(JSON.stringify(r))),
      ).toEqual(before[table].filter((r) => /case2/.test(JSON.stringify(r))));

    await owner.query(
      "update cases set state = 'closed' where workspace_id = $1 and id = 'case2'",
      [ws],
    );
    expect(await blank(ws, "case2")).toBe(true);
    expect(await placesOf(owner, who)).toEqual([]);
    expect((await rowsIn(owner, ws)).shop_orders).toEqual([
      before.shop_orders[0],
    ]);
  });

  test("another customer keeps theirs", async () => {
    const ws = await workspaceWith(owner, connected);
    const other = someone();
    await caseOf(owner, ws, someone());
    await caseOf(owner, ws, other, {
      id: "case2",
      customer: "c2",
      orders: [2001, 2002],
      at: daysAgo(10),
    });
    const theirs = async () => {
      const { shop_customers, shop_orders } = await rowsIn(owner, ws);
      return [
        shop_customers.filter((c) => c.id === "c2"),
        shop_orders.filter((o) => o.customer_id === "c2"),
      ];
    };
    const before = await theirs();
    expect(before.map((rows) => rows.length)).toEqual([1, 2]);
    expect(await blank(ws)).toBe(true);
    expect(await theirs()).toEqual(before);
  });

  // A copy that finds nobody at Shopify under an address, or somebody else,
  // takes the customer off the case. Nobody asks for the name again.
  test.each([
    ["draft", "select $1::text"],
    [
      "question",
      `with draft as (update proposals set order_number = null
         where workspace_id = $1 and case_id = 'case2')
       update asks set facts = facts || '{"orderNumber": 2001}'
         where workspace_id = $1 and case_id = 'case2'`,
    ],
  ])("one whose case lost them goes with it, and no sooner: its %s rests on an order", async (_, rests) => {
    const ws = await workspaceWith(owner, connected);
    const [who, lost] = [someone(), someone()];
    await caseOf(owner, ws, who);
    await caseOf(owner, ws, lost, {
      id: "case2",
      state: "waiting",
      customer: "c2",
      orders: [2001, 2002],
      at: daysAgo(10),
    });
    await owner.query(
      "update cases set customer_id = null where workspace_id = $1 and id = 'case2'",
      [ws],
    );
    await owner.query(rests, [ws]);
    const theirs = async () =>
      (await rowsIn(owner, ws)).shop_orders.filter(
        (o) => o.customer_id === "c2",
      );
    expect(await blank(ws)).toBe(true);
    expect(await theirs()).toHaveLength(2);
    expect(await placesOf(owner, lost)).toContain("shop_customers.name");

    await owner.query(
      "update stores set removed_at = $2 where workspace_id = $1",
      [ws, daysAgo(3)],
    );
    expect(await blank(ws, "case2")).toBe(true);
    expect(await placesOf(owner, lost)).toEqual([]);
    expect(await theirs()).toHaveLength(1);
  });
});

describe("an order that something was done on", () => {
  test("stays for what a case did. For what only the shop did it goes with its customer", async () => {
    const ws = await workspaceWith(owner, connected);
    const elsewhere = await workspaceWith(owner, { removed_at: daysAgo(9) });
    await caseOf(owner, ws, someone());
    // Another customer, who still has an open case.
    await caseOf(owner, ws, someone(), {
      id: "case2",
      state: "waiting",
      customer: "c2",
      orders: [2001, 2002],
    });
    await caseOf(owner, elsewhere, someone());
    for (const [shop, order] of [
      [ws, "o1007"],
      [ws, "o1008"],
      [ws, "o2002"],
      [elsewhere, "o1008"],
    ])
      await byTheShop(owner, shop, order);
    const other = await rowsIn(owner, elsewhere);
    expect(await blank(ws)).toBe(true);
    const { shop_orders, shop_actions } = await rowsIn(owner, ws);
    expect(shop_orders.map((o) => o.id).sort()).toEqual([
      "o1007",
      "o2001",
      "o2002",
    ]);
    expect(shop_actions.map((a) => a.id).sort()).toEqual([
      "case1-act",
      "case2-act",
      "refund-o1007",
      "refund-o2002",
    ]);
    expect(await rowsIn(owner, elsewhere)).toEqual(other);
  });
});

test("of a draft's clauses, what has another form than a clause's number goes", async () => {
  const ws = await workspaceWith(owner, connected);
  await caseOf(owner, ws, someone());
  await owner.query(
    `update proposals set clauses = $2 where workspace_id = $1`,
    [
      ws,
      JSON.stringify([
        "8.10",
        "4.1 says Mara",
        "Mara",
        "4.1\nMara",
        "",
        "123.4",
        "2.1",
      ]),
    ],
  );
  expect(await blank(ws)).toBe(true);
  const [draft] = (await rowsIn(owner, ws)).proposals;
  expect(draft.clauses).toEqual(["8.10", "2.1"]);
});

describe("an item without a product at Shopify, as one typed by hand", () => {
  test("another customer keeps theirs, and the name of a product at Shopify is nobody's", async () => {
    const ws = await workspaceWith(owner, connected);
    const elsewhere = await workspaceWith(owner, connected);
    const [who, other] = [someone(), someone()];
    await caseOf(owner, ws, who);
    await caseOf(owner, ws, other, {
      id: "case2",
      customer: "c2",
      orders: [2001],
      at: daysAgo(10),
    });
    await caseOf(owner, elsewhere, who);
    const names = async (shop: string) =>
      (await rowsIn(owner, shop)).shop_products.map((p) => [p.id, p.name]);
    const there = await names(elsewhere);
    const theirs = (await names(ws)).filter(([id]) => id === "line-200102");
    expect(theirs).toHaveLength(1);
    expect(await blank(ws)).toBe(true);
    expect(await names(ws)).toEqual([
      ["line-100702", "An item whose name was deleted"],
      ["line-100802", "An item whose name was deleted"],
      ...theirs,
      ["p-c1", "Mug"],
      ["p-c2", "Mug"],
    ]);
    expect(await names(elsewhere)).toEqual(there);
  });
});

describe("the wall around it", () => {
  test("only the app may call it, and it is written to be safe with the owner's rights", async () => {
    const { rows } = await owner.query(
      `select p.prosecdef definer, p.proconfig config, p.pronargs args,
         array(select r from unnest(array['shepley_app', 'shepley_auth', 'public']) r
               where has_function_privilege(r, p.oid, 'execute')) may
       from pg_proc p where p.proname = 'blank_case'`,
    );
    expect(rows).toEqual([
      {
        definer: true,
        config: ['search_path=""'],
        args: 1,
        may: ["shepley_app"],
      },
    ]);
    const auth = new pg.Client({
      connectionString: process.env.AUTH_DATABASE_URL,
    });
    await auth.connect();
    try {
      expect(await refusal(auth.query("select blank_case('case1')"))).toBe(
        "permission denied for function blank_case",
      );
    } finally {
      await auth.end();
    }
  });

  test("nobody but the owner of the tables may call the one that asks nothing", async () => {
    const { rows } = await owner.query(
      `select p.prosecdef definer, p.proconfig config, p.proowner = t.relowner owns,
         p.proacl::text rights, r.rolname who
       from pg_proc p join pg_class t on t.oid = 'public.cases'::regclass
       join pg_roles r on r.oid = p.proowner where p.proname = 'blank_now'`,
    );
    // Its list of rights has one entry: the owner's own.
    expect(rows).toEqual([
      {
        definer: true,
        config: ['search_path=""'],
        owns: true,
        who: expect.any(String),
        rights: `{${rows[0]?.who}=X/${rows[0]?.who}}`,
      },
    ]);
    const ws = await workspaceWith(owner, { removed_at: daysAgo(9) });
    await caseOf(owner, ws, someone());
    const before = await rowsIn(owner, ws);
    for (const connectionString of [
      process.env.DATABASE_URL,
      process.env.AUTH_DATABASE_URL,
    ]) {
      const role = new pg.Client({ connectionString });
      await role.connect();
      try {
        await role.query("select set_config('app.workspace_id', $1, false)", [
          ws,
        ]);
        for (const which of ["'case1'", "null"])
          expect(await refusal(role.query(`select blank_now(${which})`))).toBe(
            "permission denied for function blank_now",
          );
      } finally {
        await role.end();
      }
    }
    expect(await rowsIn(owner, ws)).toEqual(before);
  });

  test("the app itself still changes and deletes no event, also of a case that is due", async () => {
    const ws = await workspaceWith(owner, connected);
    await caseOf(owner, ws, someone());
    const before = await rowsIn(owner, ws);
    const tries: ((tx: Tx) => Promise<unknown>)[] = [
      (tx) => tx.update(caseEvents).set({ data: {} }),
      (tx) => tx.delete(caseEvents),
      (tx) => tx.update(decisions).set({ reason: null }),
      (tx) => tx.delete(cases),
    ];
    for (const change of tries)
      expect(await refusal(withWorkspace(ws, change))).toMatch(
        /^permission denied for table/,
      );
    expect(await rowsIn(owner, ws)).toEqual(before);
  });
});

test("the plan's count and what the models cost are the same after it", async () => {
  const ws = await workspaceWith(owner, { removed_at: daysAgo(3) });
  await caseOf(owner, ws, someone(), { at: new Date() });
  await owner.query("update cases set replay = null where workspace_id = $1", [
    ws,
  ]);
  const counted = () =>
    withWorkspace(ws, async (tx) => ({
      ...(await usage(tx, new Date())),
      cost: (await tx.select().from(caseEvents)).map((e) => e.costMicros),
    }));
  const before = await counted();
  expect(before).toEqual({ closed: 1, open: 0, cost: Array(5).fill(1200) });
  expect(await blank(ws)).toBe(true);
  expect(await counted()).toEqual(before);
});

describe("whoever is at work on a case at that moment", () => {
  const words = "my mug came cracked, says Mara";
  /** Every way in which something is added to a case or changed on it. */
  const writers: [string, (tx: Tx) => Promise<unknown>][] = [
    [
      "a turn of the crew",
      (tx) =>
        addEvent(tx, "case1", { seq: 9, kind: "model_turn", data: { words } }),
    ],
    [
      "a draft",
      (tx) =>
        saveProposal(
          tx,
          "case1",
          {
            action: "reply_only",
            orderNumber: null,
            lines: [],
            amountCents: null,
            clauses: [],
            reply: words,
          },
          "crew",
        ),
    ],
    [
      "a question",
      (tx) =>
        openAsk(tx, {
          caseId: "case1",
          proposalId: null,
          rule: "stuck",
          question: words,
          found: [words],
          wouldDo: words,
        }),
    ],
    [
      "a question alone",
      (tx) =>
        tx.insert(asks).values({
          workspaceId: sql`current_setting('app.workspace_id')`,
          id: "case1-a3",
          caseId: "case1",
          rule: "stuck",
          question: words,
          found: [words],
          wouldDo: words,
        }),
    ],
    [
      "an answer",
      (tx) =>
        tx.insert(decisions).values({
          workspaceId: sql`current_setting('app.workspace_id')`,
          askId: "case1-a2",
          choice: "decline",
          reason: words,
          userId: "u1",
        }),
    ],
    [
      "the reply that went out",
      (tx) =>
        tx.update(cases).set({ reply: words }).where(eq(cases.id, "case1")),
    ],
  ];
  /** A case that waits in a store that left, with a second question. */
  async function waiting() {
    const ws = await workspaceWith(owner, { removed_at: daysAgo(3) });
    await caseOf(owner, ws, someone(), { state: "waiting", at: new Date() });
    await put(owner, "asks", {
      workspace_id: ws,
      id: "case1-a2",
      case_id: "case1",
      rule: "stuck",
      question: "?",
      found: "[]",
      would_do: "",
    });
    return ws;
  }
  const back = (ws: string) =>
    owner.query(
      `select 'x' from (
         select t::text from cases t where workspace_id = $1
         union all select t::text from case_events t where workspace_id = $1
         union all select t::text from proposals t where workspace_id = $1
         union all select t::text from asks t where workspace_id = $1
         union all select t::text from decisions t where workspace_id = $1
       ) all_of_it (row) where row like '%says Mara%'`,
      [ws],
    );

  test.each(writers)("%s that comes after it is refused", async (_, write) => {
    const ws = await waiting();
    expect(await blank(ws)).toBe(true);
    const before = await rowsIn(owner, ws);
    expect(await refusal(withWorkspace(ws, write))).toBe(
      "The customer's words of this case were deleted",
    );
    expect(await rowsIn(owner, ws)).toEqual(before);
  });

  /** Starts `second` while `first` has not ended, and ends that once it waits. */
  async function during(
    ws: string,
    first: (tx: Tx) => Promise<unknown>,
    second: () => Promise<unknown>,
  ) {
    let late: Promise<unknown> | undefined;
    await withWorkspace(ws, async (tx) => {
      await first(tx);
      const [{ pid }] = (
        await tx.execute<{ pid: number }>(sql`select pg_backend_pid() pid`)
      ).rows;
      late = second();
      late.catch(() => {});
      await vi.waitFor(async () => {
        const { rowCount } = await owner.query(
          "select from pg_stat_activity where $1 = any (pg_blocking_pids(pid))",
          [pid],
        );
        expect(rowCount).toBe(1);
      }, 10_000);
    });
    return late;
  }

  test.each(
    writers,
  )("%s that comes while it is at work waits, and is refused", async (_, write) => {
    const ws = await waiting();
    await expect(
      during(
        ws,
        (tx) => tx.execute(sql`select blank_case('case1')`),
        () => withWorkspace(ws, write),
      ).catch((e) => Promise.reject(e.cause ?? e)),
    ).rejects.toThrow("The customer's words of this case were deleted");
    expect((await back(ws)).rowCount).toBe(0);
  });

  test.each(
    writers,
  )("%s that came just before it is blanked with the rest", async (_, write) => {
    const ws = await waiting();
    expect(await during(ws, write, () => blank(ws))).toBe(true);
    expect((await back(ws)).rowCount).toBe(0);
  });

  /** What a copy does first: it stores the customer. */
  const copied = (tx: Tx, name: string) =>
    tx.update(shopCustomers).set({ name }).where(eq(shopCustomers.id, "c1"));
  const nowOf = (tx: Tx, caseId: string) =>
    tx.update(cases).set({ customerId: "c1" }).where(eq(cases.id, caseId));

  test("a first copy for a new case of the same customer: that case keeps the name and the orders", async () => {
    const ws = await workspaceWith(owner, connected);
    const who = someone();
    await caseOf(owner, ws, who);
    await caseOf(owner, ws, someone(), {
      id: "case2",
      state: "working",
      customer: null,
      orders: [],
    });
    const before = await rowsIn(owner, ws);
    const done = during(
      ws,
      async (tx) => {
        await copied(tx, "Mara Again");
        await nowOf(tx, "case2");
      },
      () => blank(ws),
    );
    expect(await done).toBe(true);
    const after = await rowsIn(owner, ws);
    expect(after.shop_customers).toEqual([
      { ...before.shop_customers[0], name: "Mara Again" },
    ]);
    expect(after.shop_orders).toEqual(before.shop_orders);
  });

  test("a copy for somebody who was blanked before, and still has an order: that stays too", async () => {
    const ws = await workspaceWith(owner, connected);
    await caseOf(owner, ws, someone());
    await caseOf(owner, ws, someone(), {
      id: "case2",
      customer: "c2",
      orders: [2001],
    });
    await caseOf(owner, ws, someone(), {
      id: "case3",
      state: "working",
      customer: null,
      orders: [],
    });
    // As `pnpm forget` leaves them while somebody else's case rests on 1008.
    await owner.query(
      "update shop_customers set name = '', email = '' where workspace_id = $1 and id = 'c1'",
      [ws],
    );
    await owner.query(
      "update proposals set order_number = 1008 where workspace_id = $1 and case_id = 'case2'",
      [ws],
    );
    expect(await blank(ws)).toBe(true);
    const done = during(
      ws,
      async (tx) => {
        await copied(tx, "Mara Again");
        await nowOf(tx, "case3");
      },
      () => blank(ws, "case2"),
    );
    expect(await done).toBe(true);
    const { shop_orders } = await rowsIn(owner, ws);
    expect(shop_orders.map((o) => o.number)).toEqual([1007, 1008, 2001]);
  });

  // A copy takes the customer and then the case, this the other way round.
  test("a copy of the same case at that moment: the database stops one of the two, and the next try leaves nothing", async () => {
    const ws = await workspaceWith(owner, connected);
    const who = someone();
    await caseOf(owner, ws, who);
    let blanking: Promise<unknown> = Promise.resolve();
    const copying = withWorkspace(ws, async (tx) => {
      await copied(tx, who.name);
      const [{ pid }] = (
        await tx.execute<{ pid: number }>(sql`select pg_backend_pid() pid`)
      ).rows;
      blanking = blank(ws);
      blanking.catch(() => {});
      await vi.waitFor(async () => {
        const { rowCount } = await owner.query(
          "select from pg_stat_activity where $1 = any (pg_blocking_pids(pid))",
          [pid],
        );
        expect(rowCount).toBe(1);
      }, 10_000);
      await nowOf(tx, "case1");
    });
    const ends = [await refusal(copying), await refusal(blanking)];
    expect(ends.sort()).toEqual(["deadlock detected", "nothing was refused"]);
    await blank(ws);
    expect(await placesOf(owner, who)).toEqual([]);
  });

  test("a case that somebody was at work on just before is not due", async () => {
    const ws = await workspaceWith(owner, connected);
    await caseOf(owner, ws, someone());
    const [[, turn]] = writers;
    expect(await during(ws, turn, () => blank(ws))).toBe(false);
    expect((await back(ws)).rowCount).toBe(1);
  });
});
