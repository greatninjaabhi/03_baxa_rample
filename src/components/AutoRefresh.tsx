"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Refreshes the page view while work is in progress. Jobs advance on the server regardless. */
export function AutoRefresh({ active, ms = 4000 }: { active: boolean; ms?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), ms);
    return () => clearInterval(t);
  }, [active, ms, router]);
  return null;
}
