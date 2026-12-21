import { sheet } from "./screen";

/** Row-shaped placeholders. `late` hides them for 300 ms, so a quick page never flashes. */
export default function Loading() {
  return (
    <output
      className={`late block max-w-[18rem] divide-y divide-line ${sheet}`}
    >
      <span className="sr-only">Loading asks</span>
      {["w-40", "w-32", "w-44", "w-36"].map((width) => (
        <span key={width} className="block px-4 py-3">
          <span className={`block h-3 rounded-sm bg-line ${width}`} />
          <span className="mt-2 block h-3 w-20 rounded-sm bg-line" />
        </span>
      ))}
    </output>
  );
}
