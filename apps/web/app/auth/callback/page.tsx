"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { setToken } from "@/lib/api";

/** The API redirects here with the session in the URL fragment (never sent to any server). */
export default function Callback() {
  const router = useRouter();
  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
    if (token) setToken(token);
    window.history.replaceState(null, "", "/auth/callback");
    router.replace(token ? "/" : "/login");
  }, [router]);
  return <p style={{ padding: 40 }}>Signing you in...</p>;
}
