"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeftRight, Calculator, GitBranch } from "lucide-react";
import { cx } from "../ui";

const TABS = [
  { href: "/app/calculate/", label: "Calculate", icon: Calculator, hint: "One shipment, one mode" },
  { href: "/app/compare/", label: "Compare modes", icon: ArrowLeftRight, hint: "Road, rail, air and sea for the same cargo" },
  { href: "/app/chain/", label: "Multimodal chain", icon: GitBranch, hint: "Several legs and hubs, door to door" },
] as const;

/** The three ways to calculate, as tabs across the top of each of their pages. */
export function CalcTabs({ onNavigate }: { onNavigate?: (href: string) => void }) {
  const pathname = usePathname() ?? "";
  return (
    <nav aria-label="Ways to calculate" className="no-print mb-6 flex gap-1 overflow-x-auto rounded-2xl border border-stone-200 bg-white p-1.5 shadow-[var(--shadow-card)]">
      {TABS.map((tab) => {
        const active = pathname.startsWith(tab.href.replace(/\/$/, ""));
        const Icon = tab.icon;
        return (
          <Link key={tab.href} prefetch={false} href={tab.href} aria-current={active ? "page" : undefined} title={tab.hint} onClick={() => onNavigate?.(tab.href)}
            className={cx("flex min-w-max flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[14px] font-semibold transition",
              active ? "bg-maroon-600 text-white shadow-sm" : "text-grey-700 hover:bg-maroon-50 hover:text-maroon-800")}>
            <Icon size={16} aria-hidden="true" />{tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
