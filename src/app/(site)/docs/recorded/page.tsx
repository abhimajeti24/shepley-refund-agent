import Link from "next/link";
import { modelOn, paymentsAre } from "@/lib/env";
import { product } from "@/lib/product";
import { triedInStore } from "@/site/docs";
import { DocsPage, link, metadataOf } from "../parts";

export const metadata = metadataOf("/docs/recorded");

const file = (path: string) => `${product.repo}/blob/main/${path}`;

export default function Recorded() {
  return (
    <DocsPage
      href="/docs/recorded"
      lead={
        <p>
          In a sample shop the models&rsquo; answers are recorded, and the
          customers and orders are made up. The code that decides, asks and
          carries out is real.
        </p>
      }
      parts={[
        {
          id: "site",
          title: "On this site",
          body: (
            <dl className="space-y-4">
              <div>
                <dt className="font-semibold">Recorded</dt>
                <dd>
                  What the models say in the sample cases and on the front page.
                  They said it in real runs, and the screen gives the date.{" "}
                  {modelOn()
                    ? "No model reads a ticket that you send to a sample shop."
                    : "No model is connected, so none reads a ticket that you send."}{" "}
                  An AI app that you connect yourself can read it.{" "}
                  <Link href="/docs/mcp#sees" prefetch={false} className={link}>
                    What an app gets to see
                  </Link>
                  . If you decline in a sample case, the agents do not read your
                  reason. What they do next is a recording too, or the recording
                  ends and you finish the case.
                </dd>
              </div>
              <div>
                <dt className="font-semibold">Made up</dt>
                <dd>
                  The shop, its customers and its orders. A refund is an entry
                  in the sample shop, and no real money moves.
                </dd>
              </div>
              {paymentsAre() === "test" && (
                <div>
                  <dt className="font-semibold">In test mode</dt>
                  <dd>
                    The payment for the Team plan. It is made on
                    Razorpay&rsquo;s own page with a test card, and no money
                    moves.{" "}
                    <Link href="/docs/plans" prefetch={false} className={link}>
                      Plans
                    </Link>
                  </dd>
                </div>
              )}
              <div>
                <dt className="font-semibold">Real</dt>
                <dd>
                  In a shop you open, the rules, the database, the API, the
                  saved answers, and what is carried out after you approve. Each
                  case is a durable run: it waits for you as long as the shop is
                  open, and after a crash it goes on from where it was. The
                  cases on the front page were worked beforehand.
                </dd>
                {paymentsAre() === "live" && (
                  <dd className="mt-2">
                    The payment for the Team plan. It is made on
                    Razorpay&rsquo;s own page.{" "}
                    <Link href="/docs/plans" prefetch={false} className={link}>
                      Plans
                    </Link>
                  </dd>
                )}
              </div>
            </dl>
          ),
        },
        {
          id: "repository",
          title: "In the repository",
          body: (
            <>
              <p>
                The executor is also tested with refunds in Razorpay&rsquo;s
                test mode.{" "}
                <a
                  href={file("tests/razorpay/executor.razorpay.test.ts")}
                  className={link}
                >
                  Those tests
                </a>{" "}
                are in the repository only. On this site {product.name} sends no
                refund to Razorpay.
              </p>
              <p>
                The{" "}
                <a href={file("evals/README.md")} className={link}>
                  scores
                </a>{" "}
                come from runs with real models. They list every mistake on the
                cases that were kept apart from tuning. The{" "}
                <Link href="/results" prefetch={false} className={link}>
                  Results
                </Link>{" "}
                page has the short version.
              </p>
              <p>
                You can run {product.name} yourself, with AI too. That takes an
                Anthropic key of your own, a connected Shopify store, and a Team
                plan paid at Razorpay in test mode. A sample shop gets no model
                there either.{" "}
                <a href={file(".env.example")} className={link}>
                  The example settings
                </a>{" "}
                say how, and that it costs money.
              </p>
            </>
          ),
        },
        {
          id: "missing",
          title: "Not here yet",
          body: (
            <ul className="list-disc space-y-3 pl-6 marker:text-slate">
              <li>
                You cannot connect your own store by yourself. A shop can be
                invited to connect its Shopify store. Every other shop has the
                sample customers and orders.
              </li>
              <li>
                {product.name} does nothing alone in a connected store. It
                cannot give store credit, send a replacement or make a return
                label there. Staff do that in Shopify.
              </li>
              <li>{triedInStore}</li>
              {!modelOn() && (
                <li>
                  AI for a connected shop. It is built and switched off on this
                  site, so a person gets every ticket there.{" "}
                  <Link href="/docs/plans#ai" prefetch={false} className={link}>
                    Who gets it
                  </Link>
                </li>
              )}
              <li>
                You cannot sign up by yourself. An account is by invitation for
                now, and a sign-in link goes only to someone who is invited or
                has one. For everyone else a guest shop is the way in.
              </li>
            </ul>
          ),
        },
      ]}
    />
  );
}
