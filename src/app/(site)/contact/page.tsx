import type { Metadata } from "next";
import type { ReactNode } from "react";
import { product } from "@/lib/product";
import { contact } from "@/site/contact";
import { link, Part } from "../part";

export const metadata: Metadata = {
  title: "Contact",
  description: `Who runs ${product.name}, and how to reach them.`,
};

/** As high as its row, which makes 44 px. */
const reach = `-my-2.5 inline-block py-2.5 ${link}`;

export default function Contact() {
  return (
    <div className="max-w-prose">
      <h1 className="text-3xl font-semibold">Contact</h1>
      <p className="mt-3">
        {product.name} is run by {contact.name}. Write to us, and you get an
        answer within 3 working days.
      </p>
      <dl className="mt-6">
        <Row name="Name">{contact.name}</Row>
        <Row name="Email">
          <a href={`mailto:${contact.email}`} className={reach}>
            {contact.email}
          </a>
        </Row>
        <Row name="Phone">
          <a
            href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`}
            className={reach}
          >
            {contact.phone}
          </a>
        </Row>
        <Row name="Address">{contact.address}</Row>
      </dl>

      <Part title="A security problem">
        <p>
          Please report it privately, and not by mail. Open the{" "}
          <a href={`${product.repo}/security`} className={link}>
            Security tab on GitHub
          </a>{" "}
          and choose Report a vulnerability.
        </p>
      </Part>
    </div>
  );
}

const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex items-start gap-x-4 border-b border-line py-2.5">
    <dt className="w-20 shrink-0 text-slate">{name}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </div>
);
