import Link from "next/link";
import { KEPT } from "@/daily/kept";
import { product } from "@/lib/product";
import {
  claudeTriedOn,
  copiedOrders,
  shownDays,
  signInHours,
  triedInStore,
} from "@/site/docs";
import { appPromises, promises, storePromises } from "@/site/facts";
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
          id: "apps",
          title: "When somebody connects an AI app",
          body: (
            <>
              <p>
                An app says who it is by the address of a document that it
                publishes. The person who is asked reads that address and the
                name, and says yes or no. These promises hold for every app:
              </p>
              <List of={appPromises} />
              <p>This is left open:</p>
              <ul className="list-disc space-y-2 pl-6 marker:text-slate">
                <li>
                  What an app has read cannot be taken back. It is with the
                  company behind the app.
                </li>
                <li>
                  Any app can choose any name. Check the whole address before
                  you connect one. A program on your own computer can also give
                  the address of another app, so you are asked at each new
                  sign-in, also of an app that you connected before.
                </li>
                <li>
                  In a workspace without a store of its own, an app reads what
                  customers wrote. That is marked as no instruction, but a model
                  can follow it all the same. What the app can do here stays the
                  same then. What it can do elsewhere is up to you.
                </li>
                <li>
                  Whoever takes over a session can connect an app of theirs for{" "}
                  {signInHours} hours after its sign-in, and the app goes on
                  after the session has ended. The Account page lists it.
                </li>
                <li>
                  {product.name} was tried with the official client for MCP and,
                  on {claudeTriedOn}, with Claude. No other AI app was tried
                  yet.
                </li>
              </ul>
              <p>
                <Link href="/docs/mcp" prefetch={false} className={link}>
                  What an app can ask for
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
