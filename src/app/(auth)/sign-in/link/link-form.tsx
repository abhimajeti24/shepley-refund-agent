"use client";

import { useState } from "react";
import { Button } from "@/components/button";

/** A plain form, so it also works before the page's scripts have loaded. */
export function LinkForm({
  fields,
  name,
}: {
  fields: [string, string][];
  name: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    // A second click would find the link already used, so only the first counts.
    <form
      action="/api/auth/magic-link/verify"
      className="mt-6"
      onSubmit={() => setBusy(true)}
    >
      {fields.map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      <Button type="submit" kind="primary" busy={busy} className="w-full">
        {busy ? "Signing in…" : `Sign in to ${name}`}
      </Button>
    </form>
  );
}
