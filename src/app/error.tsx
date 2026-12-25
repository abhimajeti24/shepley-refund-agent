"use client";

import { Button } from "@/components/button";

export default function Failed({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto max-w-md px-5 py-24">
      <h1 className="text-2xl font-semibold">This page didn't load</h1>
      <p className="mt-3">
        The problem is on our side. Trying again often works. If you had just
        pressed a button, check first whether it worked.
      </p>
      <Button kind="primary" onClick={retry} className="mt-5">
        Try again
      </Button>
    </main>
  );
}
