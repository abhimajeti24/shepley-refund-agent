import Link from "next/link";
import { guestLimits } from "@/guest/limits";
import { product } from "@/lib/product";
import { docsPages } from "@/site/docs";
import { DocsPage, link, metadataOf } from "./parts";

export const metadata = metadataOf("/docs");

const onward = `inline-flex min-h-11 items-center ${link}`;
const others = docsPages.filter((page) => page.href !== "/docs");

// Every sentence on the docs pages rests on the code.
export default function Start() {
  return (
    <DocsPage
      href="/docs"
      lead={
        <p>
          {product.name} works refund and return tickets for an online shop. Its
          agents read a ticket, look up the order and the shop&rsquo;s policy,
          and draft one action with a reply. Plain code then lets the draft go
          out or asks a person, who can save the answer for the next ticket like
          it.
        </p>
      }
      parts={[
        {
          id: "try",
          title: "Try it in five minutes",
          body: (
            <>
              <ol className="list-decimal space-y-3 pl-6 marker:text-slate">
                <li>
                  Press <strong>Open a guest shop</strong> at the top of this
                  page. The shop opens in its place, so keep this page open in
                  another tab. It asks for no email. You get a sample shop of
                  your own, with made-up customers and orders. It is deleted
                  after {guestLimits.hours} hours.
                </li>
                <li>
                  Press <strong>Run a sample case</strong>. A customer&rsquo;s
                  tent came late and torn. The policy does not settle it, so{" "}
                  {product.name} stops and asks you.
                </li>
                <li>
                  Read what it found, then press <strong>Approve</strong>.
                </li>
                <li>
                  {product.name} offers to remember your answer. Read when it
                  would count, then press <strong>Save answer</strong>.
                </li>
                <li>
                  Run the next sample case. Another customer has much the same
                  problem. If your saved answer covers it, it closes without
                  asking you. Open the case to see where your answer was used.
                </li>
              </ol>
              <p>
                The agents&rsquo; part of the sample cases is a recording.{" "}
                <Link href="/docs/recorded" prefetch={false} className={link}>
                  What is real and what is recorded
                </Link>{" "}
                has the rest.
              </p>
            </>
          ),
        },
        {
          id: "next",
          title: "Where to go next",
          body: (
            <ul className="space-y-2">
              {others.map(({ href, title, description }) => (
                <li key={href}>
                  <Link href={href} prefetch={false} className={onward}>
                    {title}
                  </Link>
                  <p>{description}</p>
                </li>
              ))}
              <li>
                <Link href="/results" prefetch={false} className={onward}>
                  Results
                </Link>
                <p>How often it was right in tests, and what it got wrong.</p>
              </li>
              <li>
                <a href={product.repo} className={onward}>
                  The code
                </a>
                <p>How it is built, and how to run it on your own computer.</p>
              </li>
            </ul>
          ),
        },
      ]}
    />
  );
}
