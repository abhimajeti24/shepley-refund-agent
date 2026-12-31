import Link from "next/link";
import { KEPT } from "@/daily/kept";
import { product } from "@/lib/product";
import { copiedOrders, shownDays, triedInStore } from "@/site/docs";
import { promises, storePromises } from "@/site/facts";
import { DocsPage, link, metadataOf } from "../parts";

export const metadata = metadataOf("/docs/security");

const List = ({ of }: { of: typeof promises }) => (
  <ul className="space-y-6">
    {of.map(({ text, file, test }) => (
      <li key={text}>
        <p>{text}</p>
        <p className="mt-1 text-sm text-slate">&ldquo;{test}&rdquo;</p>
        <a
          href={`${product.repo}/blob/main/${file}`}
          className={`inline-flex min-h-11 items-center text-sm break-all ${link}`}
        >
          {file}
        </a>
      </li>
    ))}
  </ul>
);

export default function Security() {
  return (
    <DocsPage
      href="/docs/security"
      lead={
        <p>
          {product.name} makes these promises, and each has a test that anyone
          can read. A test shows that a promise held in the cases it tries. It
          is not a proof.
        </p>
      }
      parts={[
        {
          id: "promises",
          title: "The promises",
          body: <List of={promises} />,
        },
        {
          id: "store",
          title: "When a shop connects its store",
          body: (
            <>
              <p>
                A shop can be invited to connect its Shopify store. Every other
                shop has the sample customers and orders. These promises hold in
                a connected store too:
              </p>
              <List of={storePromises} />
              <p>This is left open:</p>
              <ul className="list-disc space-y-2 pl-6 marker:text-slate">
                <li>
                  Whoever has both the database and the server&rsquo;s key can
                  read the access to a store.
                </li>
                <li>
                  Whoever has a message that Shopify once signed for the app of
                  a store can send it again. If Shopify has ended the access by
                  then, customers&rsquo; words are deleted after{" "}
                  {KEPT.removedHours} hours in place of {KEPT.lostDays} days.
                </li>
                <li>
                  {product.name} knows a sender only by the address that staff
                  typed or the shop&rsquo;s system sent. With the wrong address,
                  a reply can be about somebody else&rsquo;s orders.
                </li>
                <li>
                  It sees what Shopify shows it: the {copiedOrders} newest
                  orders of the last {shownDays} days.
                </li>
                <li>
                  Whoever takes over the session of someone who may approve can
                  have that shop&rsquo;s orders refunded, each up to what was
                  paid for it, and those that were not sent yet cancelled.
                </li>
                <li>
                  It cannot always tell whether a refund or a cancellation went
                  out. Then it asks a person, and takes their word unless
                  Shopify shows otherwise.
                </li>
                <li>{triedInStore}</li>
              </ul>
              <p>
                <Link href="/privacy#store" prefetch={false} className={link}>
                  What is copied from a store, and when it is deleted
                </Link>
              </p>
            </>
          ),
        },
        {
          id: "report",
          title: "More, and how to report a problem",
          body: (
            <p>
              <a
                href={`${product.repo}/blob/main/SECURITY.md`}
                className={link}
              >
                SECURITY.md
              </a>{" "}
              in the repository has the other promises, what is covered, and how
              to report a problem in private. The{" "}
              <a
                href={`${product.repo}/blob/main/docs/THREAT-MODEL.md`}
                className={link}
              >
                threat model
              </a>{" "}
              says who might attack, what stops them and what is left open.
            </p>
          ),
        },
      ]}
    />
  );
}
