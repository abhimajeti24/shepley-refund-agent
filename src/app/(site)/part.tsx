import type { ReactNode } from "react";

export const link =
  "text-carbon underline underline-offset-4 hover:no-underline";

export const Part = ({
  id,
  title,
  children,
}: {
  /** Where another page leads to it. */
  id?: string;
  title: string;
  children: ReactNode;
}) => (
  <section id={id} className="mt-10 scroll-mt-6">
    <h2 className="text-xl font-semibold">{title}</h2>
    <div className="mt-2 space-y-3">{children}</div>
  </section>
);
