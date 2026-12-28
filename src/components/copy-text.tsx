"use client";

import { useState } from "react";
import { Button } from "./button";

/**
 * Puts exactly this text on the clipboard. It stands beside the text itself,
 * which can be selected where the browser refuses.
 */
export function CopyText({ text, name }: { text: string; name: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);

  async function copy() {
    // Said anew after each press, or a screen reader stays silent.
    setCopied(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button onClick={copy}>{name}</Button>
      <output className={copied === false ? "text-red" : ""}>
        {copied === null
          ? ""
          : copied
            ? "Copied."
            : "Your browser didn't allow it. Select the text and copy it."}
      </output>
    </div>
  );
}
