"use client";

import { useState } from "react";
import { Button } from "./button";

/**
 * Puts exactly this text on the clipboard. `copy` tells whether it is there, and
 * `said` is the line that says so, with these words where the browser refuses.
 */
export function useCopy(text: string, refused: string) {
  const [copied, setCopied] = useState<boolean | null>(null);

  async function copy() {
    // Said anew after each press, or a screen reader stays silent.
    setCopied(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      return true;
    } catch {
      setCopied(false);
      return false;
    }
  }

  const said = (
    <output className={copied === false ? "text-red" : ""}>
      {copied === null ? "" : copied ? "Copied." : refused}
    </output>
  );
  return { copy, said };
}

/** A button for a text that stands beside it, where it can be selected by hand. */
export function CopyText({ text, name }: { text: string; name: string }) {
  const { copy, said } = useCopy(
    text,
    "Your browser didn't allow it. Select the text and copy it.",
  );
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button onClick={copy}>{name}</Button>
      {said}
    </div>
  );
}
