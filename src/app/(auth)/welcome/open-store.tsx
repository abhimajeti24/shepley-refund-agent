"use client";

import { useActionState } from "react";
import { Button } from "@/components/button";
import { openStoreAction } from "./actions";

/** In place of the form, for someone who is invited for a store. */
export function OpenStore({ store }: { store: string }) {
  const [problem, open, busy] = useActionState(openStoreAction, "");
  return (
    <>
      <h1 className="text-2xl font-semibold">Open your workspace</h1>
      <p className="mt-3 break-words">
        You are invited to work on the tickets of {store}.
      </p>
      {/* A plain form, so it also works before the page's scripts have loaded. */}
      <form action={open} className="mt-6">
        <Button type="submit" kind="primary" busy={busy} className="w-full">
          {busy ? "Opening…" : "Open workspace"}
        </Button>
        {problem && !busy && (
          <p role="alert" className="mt-1.5 text-sm text-red">
            {problem}
          </p>
        )}
      </form>
    </>
  );
}
