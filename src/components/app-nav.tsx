"use client";

import { Activity, BarChart3, Bell, Brain, CircleDollarSign, Inbox, KanbanSquare, LayoutDashboard, MessageSquareText, MonitorSmartphone, Search, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";

const SECTIONS = [
  { title: null, items: [{ href: "/", label: "Overview", icon: LayoutDashboard }] },
  {
    title: "Find leads",
    items: [
      { href: "/discovery", label: "Discovery", icon: Search },
      { href: "/analysis", label: "AI Analysis", icon: Brain },
    ],
  },
  {
    title: "Outreach",
    items: [
      { href: "/messages", label: "Message Generator", icon: MessageSquareText },
      { href: "/demos", label: "Demo Sites", icon: MonitorSmartphone },
      { href: "/inbox", label: "Outreach Inbox", icon: Inbox },
      { href: "/follow-ups", label: "Follow-ups", icon: Bell },
    ],
  },
  {
    title: "Deals",
    items: [
      { href: "/pipeline", label: "Pipeline", icon: KanbanSquare },
      { href: "/revenue", label: "Revenue", icon: CircleDollarSign },
      { href: "/analytics", label: "Analytics", icon: BarChart3 },
    ],
  },
  {
    title: "System",
    items: [
      { href: "/activity", label: "Activity", icon: Activity },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

type Counts = { review: number; followUps: number; jobs: number };

export function AppNav({ counts }: { counts: Counts }) {
  return <NavLinks path={usePathname()} counts={counts} />;
}

/** Hook-free so it can render in a prerendered Suspense fallback (path = null → nothing active). */
export function NavLinks({ path, counts }: { path: string | null; counts: Counts }) {
  return (
    <nav className="flex gap-1 overflow-x-auto md:flex-col md:gap-4">
      {SECTIONS.map((sec) => (
        <div key={sec.title ?? "top"} className="flex gap-1 md:flex-col md:gap-0.5">
          {sec.title && <div className="hidden px-3 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground/70 uppercase md:block">{sec.title}</div>}
          {sec.items.map(({ href, label, icon: Icon }) => {
            const active = !!path && (href === "/" ? path === "/" : path.startsWith(href) || (href === "/discovery" && path.startsWith("/creators")));
            const badge = href === "/messages" ? counts.review : href === "/follow-ups" ? counts.followUps : href === "/activity" ? counts.jobs : 0;
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm whitespace-nowrap transition-colors",
                  active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span className="flex-1">{label}</span>
                {badge > 0 && (
                  <span className={cn("rounded-full px-1.5 text-[11px] tabular-nums", active ? "bg-primary-foreground/20" : "bg-muted-foreground/15")}>
                    {badge}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
