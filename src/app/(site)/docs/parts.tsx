import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { type DocsPath, docsPages } from "@/site/docs";

export const link =
  "text-carbon underline underline-offset-4 hover:no-underline";
const aside =
  "flex min-h-11 items-center transition-colors hover:text-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink";

const pageAt = (href: DocsPath) => {
  const page = docsPages.find((p) => p.href === href);
  if (!page) throw new Error(`no docs page ${href}`);
  return page;
};
export const metadataOf = (href: DocsPath): Metadata => {
  const { title, description } = pageAt(href);
  return { title: href === "/docs" ? "Docs" : title, description };
};

/**
 * One docs page, with the list of all of them. On a wide screen this page's
 * headings stand in that list too. A layout could not know them without a
 * script, so each page hands over its parts.
 */
export function DocsPage({
  href,
  lead,
  parts,
}: {
  href: DocsPath;
  lead: ReactNode;
  parts: { id: string; title: string; body: ReactNode }[];
}) {
  return (
    <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-x-14">
      {/* Room at the edges, so that no focus ring is cut off where it scrolls. */}
      <nav
        aria-label="Docs"
        className="-mt-4 mb-8 border-b border-line pb-2 lg:sticky lg:top-4 lg:-m-2 lg:max-h-[calc(100dvh-2rem)] lg:self-start lg:overflow-y-auto lg:border-0 lg:p-2"
      >
        <ul className="flex flex-wrap gap-x-5 text-slate lg:block">
          {docsPages.map((page) => (
            <li key={page.href}>
              <Link
                href={page.href}
                prefetch={false}
                aria-current={page.href === href ? "page" : undefined}
                className={aside}
              >
                {page.name}
              </Link>
              {page.href === href && (
                <ul className="mb-2 hidden border-l border-line pl-4 text-sm lg:block">
                  {parts.map(({ id, title }) => (
                    <li key={id}>
                      <a href={`#${id}`} className={aside}>
                        {title}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0 tabular-nums">
        <h1 className="text-3xl font-semibold text-balance">
          {pageAt(href).title}
        </h1>
        <div className="mt-3 max-w-prose space-y-3">{lead}</div>
        {parts.map(({ id, title, body }) => (
          <section key={id} id={id} className="mt-12 scroll-mt-6">
            <h2 className="text-xl font-semibold">{title}</h2>
            {/* Text keeps to a readable width. Code and tables take it all. */}
            <div className="mt-3 space-y-4 [&>:is(p,ol,ul,dl)]:max-w-prose">
              {body}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

const box =
  "-mx-4 border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x";

/** Too wide for the window, it scrolls inside itself, with the arrow keys too. */
export const Code = ({
  label,
  children,
}: {
  label: string;
  children: string;
}) => (
  <section
    aria-label={label}
    // biome-ignore lint/a11y/noNoninteractiveTabindex: without it a keyboard cannot scroll the code
    tabIndex={0}
    className={`overflow-x-auto px-4 py-3 ${box}`}
  >
    <pre className="w-fit font-mono text-sm">
      <code>{children}</code>
    </pre>
  </section>
);

/** A name out of the code, in a sentence. */
export const Name = ({ children }: { children: string }) => (
  <code className="font-mono text-[0.9em]">{children}</code>
);

/** What stands in `these` is set as a name out of the code. */
const marked = (text: string) =>
  text
    .split("`")
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts never change places
    .map((part, i) => (i % 2 ? <Name key={i}>{part}</Name> : part));

/** Names out of the code, and what each means. Fits a phone as it is. */
export const Names = ({
  head,
  rows,
}: {
  head: [name: string, means: string];
  rows: { name: string; under?: string; means: ReactNode }[];
}) => (
  <div className={box}>
    <table className="w-full table-fixed text-left">
      <thead>
        <tr className="border-b border-line text-sm">
          <th scope="col" className="w-[8.5rem] px-4 py-2 sm:w-60">
            {head[0]}
          </th>
          <th scope="col" className="py-2 pr-4">
            {head[1]}
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map(({ name, under, means }) => (
          <tr key={name} className="align-top">
            <th scope="row" className="px-4 py-3 font-normal">
              <code className="font-mono text-sm">
                {name.split(/(?<=_)/).map((part, i) => (
                  // A long name breaks where its words do.
                  <span key={part}>
                    {i > 0 && <wbr />}
                    {part}
                  </span>
                ))}
              </code>
              {under && (
                <span className="block text-sm text-slate"> {under}</span>
              )}
            </th>
            <td className="space-y-1 py-3 pr-4">
              {typeof means === "string" ? marked(means) : means}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** Two short columns for each name, with a note under it. Fits a phone as it is. */
export const Numbers = ({
  head,
  rows,
}: {
  head: readonly [name: string, first: string, second: string];
  rows: [name: string, first: string, second: string, note?: string][];
}) => (
  <div className="-mx-4 max-w-prose border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x">
    <table className="w-full text-left">
      <thead>
        <tr className="border-b border-line text-sm">
          <th scope="col" className="px-4 py-2">
            {head[0]}
          </th>
          <th scope="col" className="py-2 pr-4 text-right whitespace-nowrap">
            {head[1]}
          </th>
          <th scope="col" className="py-2 pr-4 text-right whitespace-nowrap">
            {head[2]}
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map(([name, first, second, note]) => (
          <tr key={name} className="align-top">
            <th scope="row" className="px-4 py-2.5 font-normal">
              {name}
              {note && (
                <span className="block text-sm text-slate"> {note}</span>
              )}
            </th>
            <td className="py-2.5 pr-4 text-right whitespace-nowrap">
              {first}
            </td>
            <td className="py-2.5 pr-4 text-right whitespace-nowrap">
              {second}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
