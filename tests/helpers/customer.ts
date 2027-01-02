import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Facts } from "@/asks/asks";

type Db = Pick<pg.Pool, "query">;
type State = "closed" | "taken_over" | "waiting" | "working" | "in_doubt";

export const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000);
export const daysAgo = (days: number) => hoursAgo(days * 24);

/** A customer whose name, address and sentence are nowhere else in the database. */
export function someone() {
  const tag = randomUUID().slice(0, 8);
  return {
    name: `Mara Quill${tag}`,
    email: `mara.${tag}@example.com`,
    sentence: `my mug ${tag} came cracked`,
  };
}
export type Someone = ReturnType<typeof someone>;

/** Fills one row. What is no text, number, time or list of texts is JSON. */
export async function put(
  db: Db,
  table: string,
  row: Record<string, unknown>,
): Promise<void> {
  const names = Object.keys(row);
  await db.query(
    `insert into ${table} (${names.join()}) values (${names.map((_, i) => `$${i + 1}`)})`,
    Object.values(row),
  );
}
const json = (value: unknown) => JSON.stringify(value);

/** A workspace, and the store it is for. Null leaves it a sample shop. */
export async function workspaceWith(
  db: Db,
  store: { removed_at?: Date; lost_at?: Date } | null,
): Promise<string> {
  const id = `ws_${randomUUID()}`;
  await put(db, "auth.organization", {
    id,
    name: id,
    slug: id,
    created_at: new Date(),
  });
  if (store)
    await put(db, "stores", {
      workspace_id: id,
      address: `example-store-${randomUUID()}.myshopify.com`,
      currency: "USD",
      connected_at: daysAgo(300),
      // Its admins were told of the loss then.
      lost_told_at: store.removed_at ?? store.lost_at ?? null,
      ...store,
    });
  return id;
}

/**
 * A case with this customer's name, address and sentence in every place that a
 * case has, and two orders of theirs. Something was done on the first. The ids
 * are the same in every workspace, so what reaches into another one shows.
 */
export async function caseOf(
  db: Db,
  workspace_id: string,
  who: Someone,
  {
    id = "case1",
    state = "closed",
    at = daysAgo(91),
    customer = "c1",
    orders = [1007, 1008],
  }: {
    id?: string;
    state?: State;
    /** When everything in it happened. */
    at?: Date;
    customer?: string | null;
    orders?: number[];
  } = {},
): Promise<string> {
  const all = `${who.name}, ${who.email}: ${who.sentence}`;
  const add = (table: string, row: Record<string, unknown>) =>
    put(db, table, { workspace_id, ...row });
  const { rowCount: known } = await db.query(
    "select from shop_customers where workspace_id = $1 and id = $2",
    [workspace_id, customer],
  );
  if (customer && !known) {
    await add("shop_customers", {
      id: customer,
      name: who.name,
      email: who.email,
      created_at: daysAgo(400),
      copied_at: at,
    });
    await add("shop_products", {
      id: `p-${customer}`,
      name: "Mug",
      category: "mugs",
    });
    for (const number of orders) {
      const order = { order_id: `o${number}` };
      await add("shop_orders", {
        id: order.order_id,
        number,
        customer_id: customer,
        status: "delivered",
        total_cents: 2400,
        card_last4: "4242",
        ordered_at: daysAgo(120),
      });
      await add("shop_order_lines", {
        ...order,
        id: `${number}01`,
        product_id: `p-${customer}`,
        quantity: 1,
        unit_cents: 2400,
      });
      // One that staff typed by hand, as rowOfLine stores it.
      await add("shop_products", {
        id: `line-${number}02`,
        sku: who.sentence,
        name: `Gift wrap, ${all}`,
        category: "",
      });
      await add("shop_order_lines", {
        ...order,
        id: `${number}02`,
        product_id: `line-${number}02`,
        quantity: 1,
        unit_cents: 0,
      });
      await add("shop_shipments", {
        ...order,
        id: `s${number}`,
        carrier: "UPS",
      });
    }
  }
  const [order = null] = orders;
  const facts = {
    status: "delivered",
    refundedCents: 1200,
    settled: { [`${order}01`]: 1200 },
    deliveredOn: "2026-12-01",
    storeCreditCents: 0,
    returnLabels: 1,
    misfit: ["edited"],
    hidden: false,
  } satisfies Facts;
  await add("cases", {
    id,
    customer_id: customer,
    from_email: who.email,
    subject: `About ${who.sentence}`,
    message: all,
    state,
    reply: all,
    ask: json({ question: all }),
    replay: json({ turns: [{ text: all }] }),
    idempotency_key: `${id} ${who.email}`,
    run_id: `wrun_${id}`,
    created_at: at,
  });
  const draft = {
    case_id: id,
    action: "refund",
    order_number: order,
    lines: json(order ? [{ lineId: `${order}01`, quantity: 1 }] : []),
    amount_cents: 2400,
    // The model fills this, and nothing checks what before it is stored.
    clauses: json(["4.1", all]),
    hash: "x",
    created_at: at,
  };
  await add("proposals", {
    ...draft,
    id: `${id}-p1`,
    reply: all,
    author: "crew",
  });
  await add("asks", {
    id: `${id}-a1`,
    case_id: id,
    proposal_id: `${id}-p1`,
    rule: "real_shop",
    question: `Refund ${who.name}?`,
    found: json([all]),
    would_do: all,
    facts: json(facts),
    open: json([{ kind: "policy_silent", what: all, facts: {}, known: true }]),
    created_at: at,
  });
  const decision = {
    askId: `${id}-a1`,
    choice: "decline",
    proposalId: null,
    reason: all,
    facts,
  };
  const said = { role: "intake", content: [{ type: "text", text: all }] };
  for (const [i, [kind, data]] of [
    ["model_turn", said],
    ["tool_result", said],
    ["outcome", { state: "waiting", signals: { steering: all } }],
    ["decision", decision],
    ["undo", { askId: `${id}-a1`, userId: "u1" }],
  ].entries())
    await add("case_events", {
      case_id: id,
      seq: i + 1,
      kind,
      data: json(data),
      cost_micros: 1200,
      created_at: at,
    });
  await add("decisions", {
    ask_id: `${id}-a1`,
    choice: "decline",
    reason: all,
    user_id: "u1",
    created_at: at,
  });
  await add("executions", {
    id: `${id}-x1`,
    proposal_id: `${id}-p1`,
    state: "done",
    created_at: at,
    updated_at: at,
  });
  await add("misfits", { case_id: id, reason: "gift_card", created_at: at });
  await add("ask_mails", {
    ask_id: `${id}-a1`,
    user_id: "u1",
    kind: "first",
    created_at: at,
  });
  if (order)
    await add("shop_actions", {
      id: `${id}-act`,
      case_id: id,
      order_id: `o${order}`,
      kind: "refund",
      amount_cents: 2400,
      lines: draft.lines,
      execution_id: `${id}-x1`,
      created_at: at,
    });
  return id;
}

/**
 * Every column of every table that holds one of these, whatever its type and
 * its table. A column added later is searched like the others. Each text is put
 * in small letters once, by the plain rules: `ilike` does it for every pattern
 * and by the rules of a language, which takes seconds in a full database.
 */
export async function placesOf(db: Db, who: Someone): Promise<string[]> {
  const { rows: columns } = await db.query<{ place: string; query: string }>(
    `select format('%I.%I', table_name, column_name) place,
       format('select %L place from %I.%I where lower(%I::text collate "C") like any ($1)',
         format('%I.%I', table_name, column_name), table_schema, table_name, column_name) query
     from information_schema.columns
     join information_schema.tables using (table_schema, table_name)
     where table_type = 'BASE TABLE'
       and table_schema not in ('pg_catalog', 'information_schema')`,
  );
  const { rows } = await db.query<{ place: string }>(
    columns.map((c) => c.query).join(" union "),
    [Object.values(who).map((text) => `%${text.toLowerCase()}%`)],
  );
  return rows.map((r) => r.place).sort();
}

/** Everything a workspace has, by table, as the database holds it. */
export async function rowsIn(db: Db, workspaceId: string) {
  const { rows: tables } = await db.query<{ name: string }>(
    `select table_name name from information_schema.columns
     where table_schema = 'public' and column_name = 'workspace_id'
     order by 1`,
  );
  const all: Record<string, Record<string, unknown>[]> = {};
  for (const { name } of tables) {
    const { rows } = await db.query(
      `select to_jsonb(t) row from ${name} t where workspace_id = $1 order by t::text`,
      [workspaceId],
    );
    all[name] = rows.map((r) => r.row);
  }
  return all;
}
