import type { ComponentProps, ReactNode } from "react";

export function TextField({
  id,
  label,
  hint,
  problem,
  ...rest
}: ComponentProps<"input"> & {
  id: string;
  label: ReactNode;
  hint?: string;
  problem?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <input
        id={id}
        name={id}
        required
        aria-invalid={problem ? true : undefined}
        aria-describedby={`${id}-note`}
        className="mt-1.5 block h-11 w-full rounded-sm border border-slate bg-paper px-3 caret-carbon aria-invalid:border-red"
        {...rest}
      />
      <p
        id={`${id}-note`}
        role={problem ? "alert" : undefined}
        className={`mt-1.5 text-sm ${problem ? "text-red" : "text-slate"}`}
      >
        {problem || hint}
      </p>
    </div>
  );
}
