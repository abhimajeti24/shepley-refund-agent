"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** While a case runs, its page reads it again every 2 seconds. */
export function Live() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 2_000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
