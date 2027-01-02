import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { pageMember } from "@/auth/page";
import { withWorkspace } from "@/db/client";
import { DELETED, day, daysLate, money, statusWords } from "@/lib/format";
import {
  getOrder,
  type OrderDetail,
  parseOrderNumber,
  storeCreditOf,
} from "@/shop/queries";
import { type Currency, currencyOf } from "@/shop/store";

const band = "border-t border-line px-4 py-5 sm:px-6";
const firstCell = "py-3 pl-4 sm:pl-6";
const lastCell = "py-3 pr-4 text-right sm:pr-6";
const middleCell = "px-3 py-3 text-right";
const wide = "hidden sm:table-cell";

export async function generateMetadata({
  params,
}: PageProps<"/shop/[number]">): Promise<Metadata> {
  const number = parseOrderNumber((await params).number);
  return { title: number ? `Order ${number}` : "Page not found" };
}

export default async function Order({ params }: PageProps<"/shop/[number]">) {
  const asked = (await params).number;
  const member = await pageMember(`/shop/${asked}`);
  const number = parseOrderNumber(asked);
  const order =
    number === null
      ? null
      : await withWorkspace(member.workspaceId, async (tx) => {
          const found = await getOrder(tx, number);
          return (
            found && {
              ...found,
              creditCents: await storeCreditOf(tx, number),
              currency: await currencyOf(tx),
            }
          );
        });
  if (!order) notFound();

  return (
    <>
      <Link
        href="/shop"
        className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
      >
        All orders
      </Link>
      <div className="mt-2 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <article className="sheet">
          <header className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-5 sm:px-6">
            <h1 className="text-2xl font-semibold tabular-nums">
              Order {order.number}
            </h1>
            <p className="rounded-sm bg-rail px-2.5 py-0.5">
              {statusWords[order.status]}
            </p>
            {order.hidden && (
              <p className="basis-full">
                This order was not in the last copy from Shopify.
              </p>
            )}
          </header>
          <Dates order={order} />
          <Lines order={order} />
        </article>
        <dl className="sheet grid gap-x-6 gap-y-5 px-4 py-5 max-xl:sm:grid-cols-2 sm:px-6">
          <Fact name="Customer">
            {order.customer.name || DELETED}
            <span className="block break-words">{order.customer.email}</span>
          </Fact>
          <Fact name="Paid with">
            {order.cardLast4
              ? `Card ending ${order.cardLast4}`
              : order.misfit?.includes("not_online")
                ? "Not paid online"
                : order.misfit?.includes("unpaid")
                  ? "Not paid in full"
                  : "Paid online"}
          </Fact>
        </dl>
      </div>
    </>
  );
}

const NOT_GIVEN = "Not given by Shopify";

/** Due next to delivered: most questions about a return start with those two. */
function Dates({
  order: { orderedAt, shipment, status },
}: {
  order: OrderDetail;
}) {
  const { dueAt, deliveredAt } = shipment ?? {};
  // It came, but nobody knows when, so nobody knows whether it was late.
  const undated = !!shipment && !deliveredAt && status === "delivered";
  const late =
    dueAt && !undated ? daysLate(dueAt, deliveredAt ?? new Date()) : 0;
  return (
    <dl className={`grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4 ${band}`}>
      <Fact name="Ordered">{day(orderedAt)}</Fact>
      <Fact name="Courier">
        {shipment ? (shipment.carrier ?? NOT_GIVEN) : "Not chosen yet"}
      </Fact>
      <Fact name="Due">
        {dueAt ? day(dueAt) : shipment ? NOT_GIVEN : "Not set yet"}
      </Fact>
      <Fact name="Delivered">
        {deliveredAt ? day(deliveredAt) : undated ? NOT_GIVEN : "Not yet"}
        {late > 0 && (
          <strong className="block font-semibold">
            {late} {late === 1 ? "day" : "days"} late
          </strong>
        )}
      </Fact>
    </dl>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt className="text-sm text-slate">{name}</dt>
    <dd className="mt-0.5 tabular-nums">{children}</dd>
  </div>
);

function Lines({
  order,
}: {
  order: OrderDetail & { creditCents: number; currency: Currency };
}) {
  const amount = (cents: number) => money(cents, order.currency);
  return (
    <table className="w-full border-t border-line text-left tabular-nums">
      <thead className="text-sm text-slate">
        <tr>
          <th scope="col" className={`${firstCell} font-normal`}>
            Item
          </th>
          <th scope="col" className={`${middleCell} ${wide} font-normal`}>
            Each
          </th>
          <th scope="col" className={`${middleCell} font-normal`}>
            Quantity
          </th>
          <th scope="col" className={`${lastCell} font-normal`}>
            Price
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line border-y border-line">
        {order.lines.map((line) => (
          <tr key={line.id} className="align-top">
            <td className={firstCell}>
              {line.name}
              {line.sku && (
                <span className="block font-mono text-sm text-slate">
                  {line.sku}
                </span>
              )}
              {line.finalSale && (
                <span className="block text-sm">Final sale</span>
              )}
            </td>
            <td className={`${middleCell} ${wide}`}>
              {amount(line.unitCents)}
            </td>
            <td className={middleCell}>{line.quantity}</td>
            <td className={lastCell}>
              {amount(line.quantity * line.unitCents)}
            </td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <Sum
          name="Total"
          amount={amount(order.totalCents)}
          className="font-semibold"
        />
        {order.refundedCents > 0 && (
          <Sum name="Refunded" amount={amount(order.refundedCents)} />
        )}
        {order.creditCents > 0 && (
          <Sum name="Store credit" amount={amount(order.creditCents)} />
        )}
      </tfoot>
    </table>
  );
}

const Sum = ({
  name,
  amount,
  className = "font-normal",
}: {
  name: string;
  amount: string;
  className?: string;
}) => (
  <tr className={className}>
    <th scope="row" className={`${firstCell} font-[inherit]`}>
      {name}
    </th>
    <td className={wide} />
    <td />
    <td className={lastCell}>{amount}</td>
  </tr>
);
