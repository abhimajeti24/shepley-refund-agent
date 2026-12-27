"use client";

import { type FormEvent, useState } from "react";
import { attempt } from "@/auth/attempt";
import { authClient } from "@/auth/client";
import { Button } from "@/components/button";
import { TextField } from "@/components/text-field";
import { useBeforeScripts } from "@/components/use-before-scripts";

export function WelcomeForm() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const off = useBeforeScripts();

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const name = String(new FormData(e.currentTarget).get("workspace"));
    setBusy(true);
    setProblem("");
    const failure = await attempt(() =>
      authClient.organization.create({ name, slug: crypto.randomUUID() }),
    );
    // Creating it also fills the shop. If that part failed, the orders page offers it again.
    if (!failure) return window.location.assign("/asks");
    // Invited for a store since the page loaded: it comes again with the button.
    if (failure.code === "STORE") return window.location.reload();
    // A try in another tab, or one whose answer got lost, may have worked.
    const mine = await authClient.organization.list().catch(() => null);
    if (mine?.data?.length) return window.location.assign("/asks");
    setBusy(false);
    setProblem(
      failure.status === 400
        ? "Use a name with 1 to 60 characters."
        : "The workspace wasn't created. Try again.",
    );
  }

  return (
    <>
      <h1 className="text-2xl font-semibold">Name your workspace</h1>
      <p className="mt-3">
        It comes with a sample shop, Tarn &amp; Field, and 1,200 made-up orders
        to look around in.
      </p>
      <form className="mt-6" onSubmit={create}>
        <TextField
          id="workspace"
          label="Workspace name"
          autoComplete="organization"
          maxLength={60}
          readOnly={busy}
          hint="Usually your shop's name. Only its members see it."
          problem={problem}
        />
        <Button
          type="submit"
          kind="primary"
          busy={busy}
          disabled={off}
          className="mt-5 w-full"
        >
          {busy ? "Setting up your sample shop…" : "Create workspace"}
        </Button>
        <output className="mt-1.5 block min-h-5 text-sm text-slate">
          {busy && "Adding the orders. This takes a few seconds."}
        </output>
      </form>
    </>
  );
}
