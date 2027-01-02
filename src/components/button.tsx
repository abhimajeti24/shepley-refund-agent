"use client";

import type { ComponentProps } from "react";

const look = {
  primary:
    "bg-carbon px-4 font-semibold text-on-carbon hover:bg-carbon/90 active:bg-carbon/80",
  secondary: "border border-edge bg-paper px-4 hover:bg-sheet active:bg-line",
  // For what cannot be taken back.
  danger:
    "border border-red bg-paper px-4 text-red hover:bg-sheet active:bg-line",
  quiet: "text-carbon underline underline-offset-4 hover:no-underline",
};

/** For a link that looks like one too. */
export const buttonLook = (kind: keyof typeof look) =>
  `min-h-11 cursor-pointer rounded-sm transition active:translate-y-px aria-disabled:cursor-default aria-disabled:translate-y-0 aria-disabled:opacity-70 disabled:cursor-default disabled:opacity-70 ${look[kind]}`;

/** A busy button stays focusable, so keyboard users keep their place. */
export function Button({
  kind = "secondary",
  busy = false,
  onClick,
  className = "",
  ...rest
}: ComponentProps<"button"> & { kind?: keyof typeof look; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      aria-disabled={busy || undefined}
      onClick={(e) => (busy ? e.preventDefault() : onClick?.(e))}
      className={`${buttonLook(kind)} ${className}`}
    />
  );
}
