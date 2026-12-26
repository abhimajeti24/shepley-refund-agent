import { grid, jobs } from "@/site/facts";
import { panel } from "../../told";

const code: Record<"gate" | "executor", [name: string, job: string]> = {
  gate: ["Gate", "Lets a draft out, or asks a person"],
  executor: ["Executor", "Carries out what was let through"],
};
const columns = {
  message: "Message",
  orders: "Orders",
  policy: "Policy",
  answers: "Saved answers",
  money: "Money",
};
const who = (names: Partial<Record<keyof typeof grid, [string, string]>>) =>
  Object.entries(names).map(([key, [name, job]]) => (
    // On a phone the job stands under the row, at the panel's full width.
    <tr key={key} className="relative">
      <th
        scope="row"
        className="pt-1.5 pr-2 pb-8 pl-4 text-left font-normal max-sm:align-top sm:pb-1.5 sm:pl-6"
      >
        <span className="font-semibold">{name}</span>
        <span className="block text-sm text-slate max-sm:absolute max-sm:bottom-2">
          {job}
        </span>
      </th>
      {Object.entries(columns).map(([column]) => {
        const can = grid[key as keyof typeof grid];
        return (
          <td
            key={column}
            className="px-0.5 pb-8 last:pr-2 max-sm:align-top sm:p-1 sm:last:pr-6"
          >
            {can[column as keyof typeof columns] ? (
              <span className="flex h-9 items-center justify-center rounded-sm bg-line sm:h-11 font-semibold">
                Yes
              </span>
            ) : (
              <span className="sr-only">No</span>
            )}
          </td>
        );
      })}
    </tr>
  ));

/** What each role and each part of the code is sent or can do. */
export const Reach = () => (
  <div className={`pb-4 ${panel}`}>
    <table aria-label="Who can touch what" className="w-full table-fixed">
      <thead className="text-xs sm:text-sm">
        <tr className="align-bottom">
          <th
            scope="col"
            className="w-[5.75rem] py-3 pl-4 text-left sm:w-2/5 sm:pl-6"
          >
            <span className="sr-only">Who</span>
          </th>
          {Object.values(columns).map((column) => (
            <th
              key={column}
              scope="col"
              className="px-0.5 py-3 font-semibold last:pr-2 sm:px-1 sm:last:pr-6"
            >
              {column}
            </th>
          ))}
        </tr>
      </thead>
      {(
        [
          ["Models", jobs],
          ["Code, not models", code],
        ] as const
      ).map(([title, names]) => (
        <tbody key={title}>
          <tr>
            <th
              scope="rowgroup"
              colSpan={Object.keys(columns).length + 1}
              className="border-t border-line pt-3 pb-1 pl-4 text-left text-sm font-normal text-slate sm:pl-6"
            >
              {title}
            </th>
          </tr>
          {who(names)}
        </tbody>
      ))}
    </table>
  </div>
);
