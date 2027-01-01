import Link from "next/link";
import { guestLimits } from "@/guest/limits";
import { product } from "@/lib/product";
import { docsPages, signInHours } from "@/site/docs";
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
        {
          id: "leave",
          title: "Take your data, or leave",
          body: (
            <>
              <p>
                An admin finds both on the Account page, under Settings. Anyone
                else can ask an admin for the file, or to delete the workspace.
                Their own account stays then. To have it deleted, ask as{" "}
                <Link href="/privacy" prefetch={false} className={link}>
                  Privacy
                </Link>{" "}
                says.
              </p>
              <p>
                <strong>Download your data</strong> gives you one JSON file. It
                has the currency of its amounts, the plan with its state, every
                version of the limits and the policy, the saved answers and
                every case. A case comes with the customer&rsquo;s email
                address, the message, the drafts and the saved answers they
                used, the questions, who decided what, and what was carried out.
                If the customer&rsquo;s name, address and messages were deleted
                from it, it says when, and has none of them.
              </p>
              <p>
                It leaves out the steps the agents took, the API keys, the AI
                apps that people connected, what is kept about mails, and the
                customers and orders of the sample shop or copied from Shopify.
                Nothing about your own sign-in is in it: no address, no passkeys
                and no sign-in records. A colleague without a name is called
                Someone. A ticket that comes in during the download, or what is
                decided during it, may be missing. If the file cannot be read to
                its end, the download fails.
              </p>
              <p>
                <strong>Delete everything</strong> deletes the workspace with
                all that is in it, and your own account. You type the
                workspace&rsquo;s name first, and it takes a sign-in from the
                last {signInHours} hours. You cannot undo it. If the workspace
                is on Team, that ends too. The other people in the workspace
                keep their accounts.{" "}
                <Link href="/privacy" prefetch={false} className={link}>
                  What the hosts keep for a while
                </Link>
              </p>
              <p>
                In a workspace that was made for a Shopify store, nobody has to
                ask. Everyone but the last admin finds{" "}
                <strong>Delete my account</strong> on the Account page, and the
                workspace stays. An admin can also remove somebody, on the
                People page under Settings, which deletes that person&rsquo;s
                account. Each time the workspace keeps their name and email
                address, to show who decided what and who made a key.
              </p>
              <p>
                If you have no workspace, the button is{" "}
                <strong>Delete this account</strong>, on the page that asks you
                to name or open one. In a guest shop the button is{" "}
                <strong>Close this shop now</strong>, and there is none for the
                download.
              </p>
            </>
          ),
        },
      ]}
    />
  );
}
