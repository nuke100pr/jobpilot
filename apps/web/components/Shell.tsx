"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, getToken, setToken } from "@/lib/api";

const LINKS = [
  { href: "/", label: "Board" },
  { href: "/pending", label: "Today" },
  { href: "/review", label: "Review" },
  { href: "/chat", label: "Chat" },
  { href: "/insights", label: "Insights" },
  { href: "/settings", label: "Settings" },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [reviewCount, setReviewCount] = useState(0);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    setReady(true);
    api<{ emailsToReview: number }>("/pending?days=1")
      .then((p) => setReviewCount(p.emailsToReview))
      .catch(() => {});
  }, [router, path]);

  if (!ready) return null;
  return (
    <div className="shell">
      <nav className="nav">
        <div className="brand">JobPilot</div>
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} className={(l.href === "/" ? path === "/" || path.startsWith("/applications") : path.startsWith(l.href)) ? "active" : ""}>
            <span>{l.label}</span>
            {l.href === "/review" && reviewCount > 0 && <span className="badge warn">{reviewCount}</span>}
          </Link>
        ))}
        <div className="spacer" />
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setToken(null);
            router.replace("/login");
          }}
        >
          Sign out
        </a>
      </nav>
      <main className="main">{children}</main>
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const tone = status === "offer" || status === "interview" ? "good" : status === "rejected" ? "bad" : status === "assessment" ? "warn" : "";
  return <span className={`badge ${tone}`}>{status}</span>;
}
