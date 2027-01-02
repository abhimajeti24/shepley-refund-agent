"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { useNews } from "@/components/use-news";

/** While someone is there, the page reads what it shows again. */
export function Live({ every = 2_000 }: { every?: number }) {
  const router = useRouter();
  useNews(
    every,
    useCallback(() => router.refresh(), [router]),
  );
  return null;
}
