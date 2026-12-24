import type { Member } from "@/auth/guard";
import { nameOf } from "@/auth/names";
import { day } from "@/lib/format";
import { sheet } from "../asks/screen";

type Version = {
  version: number;
  author: string;
  createdAt: Date;
  /** What it changed in the version before it, a line for each. */
  changes: string[];
};

/** Every version a shop saved of one of its settings, newest first. */
export async function Versions({
  all,
  none,
  member,
}: {
  all: Version[];
  /** What to say when nothing was saved yet. */
  none: string;
  member: Member;
}) {
  const names = new Map(
    await Promise.all(
      [...new Set(all.map((v) => v.author))].map(
        async (id) => [id, await nameOf(id, member)] as const,
      ),
    ),
  );
  return (
    <section aria-labelledby="versions" className="mt-10">
      <h2 id="versions" className="text-lg font-semibold">
        Earlier versions
      </h2>
      {all.length ? (
        <ul className={`mt-3 divide-y divide-line ${sheet}`}>
          {all.map((v, i) => (
            <li key={v.version} className="px-4 py-4 sm:px-6">
              <h3 className="font-semibold tabular-nums">
                Version {v.version}
                {i === 0 && ", in use"}
              </h3>
              <ul className="mt-1 space-y-1 break-words tabular-nums">
                {v.changes.map((change) => (
                  <li key={change}>{change}</li>
                ))}
              </ul>
              <p className="mt-1 text-sm text-slate tabular-nums">
                {names.get(v.author)}, {day(v.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-slate">{none}</p>
      )}
    </section>
  );
}
