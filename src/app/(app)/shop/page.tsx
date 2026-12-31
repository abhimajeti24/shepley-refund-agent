import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { type ReactNode, Suspense } from "react";
import { aloneIn, aloneWords } from "@/asks/alone";
import type { Member } from "@/auth/guard";
import { pageMember, signedInLately } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { Button } from "@/components/button";
import { TextField } from "@/components/text-field";
import { withWorkspace } from "@/db/client";
import { DELETED, day, dollars, statusWords } from "@/lib/format";
import { listOrders, parseOrderNumber } from "@/shop/queries";
import { setUp } from "@/shop/ready";
import { storeOf } from "@/shop/store";
import { appOf } from "@/shopify/calls";
import { FillShop } from "./fill-shop";
import { FirstSteps } from "./first-steps";
import { StoreCard } from "./store-card";

export const metadata: Metadata = { title: "Orders" };

const sheet =
  "-mx-4 mt-6 border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x";
const cell = "px-3 py-3 align-top";
const firstCell = `${cell} pl-4 sm:pl-5`;
const lastCell = `${cell} pr-4 text-right tabular-nums sm:pr-5`;
const wide = "hidden sm:table-cell"; // on a phone these sit under the name instead
const pageLink =
  "flex min-h-11 items-center rounded-sm border border-slate bg-paper px-4 transition-colors hover:bg-sheet";

export default async function Orders({ searchParams }: PageProps<"/shop">) {
  const { cursor, find, problem } = await searchParams;
  const asked = cursor === undefined ? undefined : String(cursor);
  // Both are there again after a sign-in on the way.
  const [name, value] = asked ? ["cursor", asked] : ["problem", problem];
  const member = await pageMember(
    value ? `/shop?${name}=${encodeURIComponent(String(value))}` : "/shop",
  );
  const before = asked === undefined ? undefined : parseOrderNumber(asked);
  if (before === null) notFound();
  const wanted = find === undefined ? "" : String(find);
  const found = parseOrderNumber(wanted.trim().replace(/^#/, ""));
  if (found) redirect(`/shop/${found}`);
  const admin = hasRole(member.role, "admin");
  const { store, setup, alone } = await withWorkspace(
    member.workspaceId,
    async (tx) => {
      const store = await storeOf(tx);
      return {
        store,
        setup: await setUp(tx, store),
        alone: store && admin ? aloneWords(await aloneIn(tx)) : null,
      };
    },
  );
  if (store)
    return (
      <>
        <h1 className="text-2xl font-semibold">Orders</h1>
        <FirstSteps of={setup} admin={admin} />
        <StoreCard
          workspace={member.workspaceId}
          address={store.address}
          state={store.state}
          who={
            !appOf(store.address)
              ? "off"
              : !admin
                ? "member"
                : (await signedInLately())
                  ? "admin"
                  : "stale"
          }
          problem={problem}
          alone={alone}
        />
      </>
    );

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-6">
        <div>
          <h1 className="text-2xl font-semibold">Orders</h1>
          <p className="mt-1 max-w-sm text-slate">
            From Tarn &amp; Field, the sample shop. People and orders are made
            up.
          </p>
        </div>
        {/* A plain form: it works before any script has loaded. */}
        <form
          action="/shop"
          className="flex w-full items-start gap-x-2 sm:w-80"
        >
          <div className="flex-1">
            <TextField
              id="find"
              label="Find an order"
              inputMode="numeric"
              autoComplete="off"
              defaultValue={wanted}
              hint="By its number, like 10482."
              problem={wanted && "Use the order number, like 10482."}
            />
          </div>
          <Button type="submit" className="mt-7.5">
            Find
          </Button>
        </form>
      </div>
      <Suspense key={before} fallback={<Waiting />}>
        <OrderTable member={member} before={before} />
      </Suspense>
    </>
  );
}

/** Only of the sample shop, which sells in dollars. */
async function OrderTable({
  member,
  before,
}: {
  member: Member;
  before?: number;
}) {
  const { orders, next } = await withWorkspace(member.workspaceId, (tx) =>
    listOrders(tx, { cursor: before, limit: 50 }),
  );
  if (!orders.length && !before)
    return <FillShop allowed={member.role === "admin"} />;

  return (
    <>
      <div className={sheet}>
        <table className="w-full text-left">
          <thead className="text-sm text-slate">
            <tr>
              <Column className={firstCell}>Order</Column>
              <Column className={cell}>Customer</Column>
              <Column className={`${cell} ${wide}`}>Status</Column>
              <Column className={`${cell} ${wide}`}>Ordered</Column>
              <Column className={lastCell}>Total</Column>
            </tr>
          </thead>
          <tbody className="divide-y divide-line border-t border-line">
            {orders.map((order) => (
              <tr
                key={order.number}
                className="relative transition-colors hover:bg-sheet"
              >
                <td className={firstCell}>
                  {/* after:inset-0 covers the row, so anywhere on it opens the order. */}
                  <Link
                    href={`/shop/${order.number}`}
                    prefetch={false}
                    className="text-carbon tabular-nums underline-offset-4 after:absolute after:inset-0 hover:underline"
                  >
                    {order.number}
                  </Link>
                </td>
                <td className={cell}>
                  <span className="break-words">
                    {order.customer.name || DELETED}
                  </span>
                  <span className="block text-sm text-slate sm:hidden">
                    {statusWords[order.status]}, {day(order.orderedAt)}
                  </span>
                </td>
                <td className={`${cell} ${wide}`}>
                  {statusWords[order.status]}
                </td>
                <td className={`${cell} ${wide} tabular-nums`}>
                  {day(order.orderedAt)}
                </td>
                <td className={lastCell}>
                  {dollars(order.totalCents)}
                  {order.refundedCents > 0 && (
                    <span className="block text-sm text-slate">
                      {dollars(order.refundedCents)} refunded
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav aria-label="Pages" className="mt-4 flex gap-x-3">
        {before && (
          <Link href="/shop" className={pageLink}>
            Newest
          </Link>
        )}
        {next && (
          <Link href={`/shop?cursor=${next}`} className={pageLink}>
            Older orders
          </Link>
        )}
      </nav>
    </>
  );
}

const Column = ({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) => (
  <th scope="col" className={`${className} font-normal`}>
    {children}
  </th>
);

/** Row-shaped placeholders. `late` hides them for 300 ms, so a quick page never flashes. */
const Waiting = () => (
  <output className={`late block divide-y divide-line ${sheet}`}>
    <span className="sr-only">Loading orders</span>
    {["w-32", "w-24", "w-36", "w-28", "w-32", "w-40", "w-24", "w-36"].map(
      (name, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows never change
          key={i}
          className="flex h-12 items-center gap-x-6 px-4 sm:px-5"
        >
          <span className="h-3 w-12 rounded-sm bg-line" />
          <span className={`h-3 rounded-sm bg-line ${name}`} />
          <span className="ml-auto h-3 w-16 rounded-sm bg-line" />
        </span>
      ),
    )}
  </output>
);
