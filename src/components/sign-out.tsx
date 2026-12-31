"use client";

import { type ComponentProps, useState } from "react";
import { attempt } from "@/auth/attempt";
import { authClient } from "@/auth/client";
import { Button } from "./button";

export function SignOut({
  kind,
  label = "Sign out",
  to = "/sign-in",
}: Pick<ComponentProps<typeof Button>, "kind"> & {
  label?: string;
  /** Where they go after it. */
  to?: string;
}) {
  const [state, setState] = useState<"ready" | "busy" | "failed">("ready");
  return (
    <>
      <Button
        kind={kind}
        busy={state === "busy"}
        onClick={async () => {
          setState("busy");
          if (await attempt(() => authClient.signOut())) setState("failed");
          // A full page load, so nothing from this person stays in memory.
          else window.location.assign(to);
        }}
      >
        {state === "busy" ? "Signing out…" : label}
      </Button>
      {state === "failed" && (
        <p role="alert" className="mt-1.5 text-sm text-red">
          You're still signed in. Try again.
        </p>
      )}
    </>
  );
}
