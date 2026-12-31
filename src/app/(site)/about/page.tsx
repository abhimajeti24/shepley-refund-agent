import type { Metadata } from "next";
import Link from "next/link";
import { modelOn } from "@/lib/env";
import { product } from "@/lib/product";
import { contact } from "@/site/contact";
import { whoGetsAi } from "@/site/docs";
import { link, Part } from "../part";

export const metadata: Metadata = {
  title: "About",
  description: `What ${product.name} does, who runs it, and how to ask for an invitation.`,
};

const onward = `inline-flex min-h-11 items-center ${link}`;

export default function About() {
  return (
    <div className="max-w-prose">
      <h1 className="text-3xl font-semibold">About {product.name}</h1>
      <p className="mt-3">
        {product.name} works refund and return tickets for online shops. Its
        agents read a ticket, look up the order and the shop&rsquo;s policy, and
        draft one action with a reply. Plain code then lets the draft go out or
        asks a person, who can save the answer for the next ticket like it.
      </p>
      <p className="mt-3">
        {modelOn()
          ? whoGetsAi
          : "No AI model is connected on this site yet, so for now every ticket that a shop sends goes to its own staff."}{" "}
        <Link href="/docs/recorded" prefetch={false} className={link}>
          What is real and what is recorded
        </Link>
      </p>

      <Part title="Who runs it">
        <p>
          {product.name} is run by {contact.name}.{" "}
          <Link href="/contact" prefetch={false} className={link}>
            Contact
          </Link>{" "}
          has the address, the phone number and the email address.
        </p>
      </Part>

      <Part title="The pilot">
        <p>
          {product.name} is in a pilot, by invitation. To ask for one, write to{" "}
          <a href={`mailto:${contact.email}`} className={link}>
            {contact.email}
          </a>
          .
        </p>
        <p>
          A shop can be invited to connect its Shopify store. None has been
          invited yet, and every other workspace has a sample shop with made-up
          orders.
        </p>
      </Part>

      <Part title="Read more">
        <ul className="space-y-2">
          <li>
            <Link href="/results" prefetch={false} className={onward}>
              Results
            </Link>
            <p>How often it was right in tests, and what it got wrong.</p>
          </li>
          <li>
            <Link href="/case-study" prefetch={false} className={onward}>
              How it was built
            </Link>
            <p>What was hard, and what went wrong on the way.</p>
          </li>
        </ul>
      </Part>
    </div>
  );
}
