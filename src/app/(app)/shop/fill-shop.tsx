"use client";

import { useActionState } from "react";
import { Button } from "@/components/button";
import { fillShop } from "./actions";

export function FillShop({ allowed }: { allowed: boolean }) {
  const [result, run, busy] = useActionState(fillShop, undefined);
  return (
    <form action={run} className="mt-8 max-w-md">
      <h2 className="text-xl font-semibold">No orders yet</h2>
      <p className="mt-2">
        {allowed
          ? "The sample orders weren't added when this workspace was made. You can add them now."
          : "The sample orders are missing. An admin of this workspace can add them."}
      </p>
      {allowed && (
        <Button type="submit" kind="primary" busy={busy} className="mt-5">
          {busy ? "Adding 1,200 orders…" : "Add the sample orders"}
        </Button>
      )}
      {result === "failed" && !busy && (
        <p role="alert" className="mt-1.5 text-sm text-red">
          The orders weren't added, and nothing was left half done. Try again.
        </p>
      )}
    </form>
  );
}
