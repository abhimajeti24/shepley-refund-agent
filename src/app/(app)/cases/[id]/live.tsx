"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { useNews } from "@/components/use-news";

/** While a case runs and someone is there, its page reads it again. */
export function Live() {
  const router = useRouter();
  useNews(
    2_000,
    useCallback(() => router.refresh(), [router]),
  );
  return null;
}
