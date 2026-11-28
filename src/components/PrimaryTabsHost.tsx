"use client";

import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import HomePage from "@/app/page";
import ExplorePage from "@/app/explore/page";
import SearchPage from "@/app/search/page";
import LibraryPage from "@/app/library/page";
import SettingsPage from "@/app/settings/page";

export type PrimaryTabRoute = "/" | "/explore" | "/search" | "/library" | "/settings";

const PRIMARY_ROUTE_SET = new Set<string>([
  "/",
  "/explore",
  "/search",
  "/library",
  "/settings",
]);

const ROUTE_CHANGE_EVENT = "soundify-primary-route-change";

export function normalizePrimaryTab(pathname: string | null | undefined): PrimaryTabRoute | null {
  if (!pathname) return "/";
  const base = pathname.split("?")[0].replace(/\/+$/, "") || "/";
  return PRIMARY_ROUTE_SET.has(base) ? (base as PrimaryTabRoute) : null;
}

export function navigatePrimaryOrFallback(
  href: string,
  fallbackPush: (target: string) => void,
): void {
  if (typeof window === "undefined") {
    fallbackPush(href);
    return;
  }
  const hasQuery = href.includes("?");
  const targetTab = normalizePrimaryTab(href);
  if (targetTab && !hasQuery) {
    const current = normalizePrimaryTab(window.location.pathname);
    if (current !== targetTab || window.location.search) {
      window.history.pushState(null, "", targetTab);
      window.dispatchEvent(new Event(ROUTE_CHANGE_EVENT));
    }
    return;
  }
  fallbackPush(href);
}

function subscribeRoute(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(ROUTE_CHANGE_EVENT, onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener(ROUTE_CHANGE_EVENT, onChange);
    window.removeEventListener("popstate", onChange);
  };
}

export function useInstantPathname(nextPathname: string): string {
  const clientPath = useSyncExternalStore(
    subscribeRoute,
    () => (typeof window !== "undefined" ? window.location.pathname || "/" : "/"),
    () => nextPathname || "/",
  );
  // If Next.js navigated away to a subpage cleanly, prefer nextPathname when clientPath disagrees
  if (normalizePrimaryTab(clientPath) !== null) {
    return clientPath;
  }
  return nextPathname || clientPath || "/";
}

function renderTabComponent(tab: PrimaryTabRoute): React.ReactNode {
  switch (tab) {
    case "/":
      return <HomePage />;
    case "/explore":
      return <ExplorePage />;
    case "/search":
      return <SearchPage />;
    case "/library":
      return <LibraryPage />;
    case "/settings":
      return <SettingsPage />;
  }
}

export function PrimaryTabsHost({
  effectivePathname,
  children,
  enterClassName = "",
}: {
  effectivePathname: string;
  children: React.ReactNode;
  enterClassName?: string;
}) {
  const activeTab = normalizePrimaryTab(effectivePathname);
  const [visitedTabs, setVisitedTabs] = useState<PrimaryTabRoute[]>(() =>
    activeTab ? [activeTab] : [],
  );

  if (activeTab && !visitedTabs.includes(activeTab)) {
    setVisitedTabs((prev) => (prev.includes(activeTab) ? prev : [...prev, activeTab]));
  }

  const scrollPositionsRef = useRef<Record<string, number>>({});
  const tabContainersRef = useRef<Partial<Record<PrimaryTabRoute, HTMLDivElement | null>>>({});
  const activeAnimRef = useRef<Animation | null>(null);
  const prevTabRef = useRef<string | null>(activeTab);

  useLayoutEffect(() => {
    if (typeof window === "undefined") return;
    const prevKey = prevTabRef.current;
    const nextKey = activeTab;
    if (prevKey && prevKey !== nextKey) {
      scrollPositionsRef.current[prevKey] = window.scrollY;
    }
    let rafId: number | null = null;
    if (nextKey && prevKey !== nextKey) {
      const savedY = scrollPositionsRef.current[nextKey] ?? 0;
      window.scrollTo({ top: savedY, behavior: "auto" });
      const prefersReduced =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const targetEl = tabContainersRef.current[nextKey];
      if (!prefersReduced && targetEl && typeof targetEl.animate === "function") {
        // Defer compositor transition by 1 frame after display:none->block so initial layout never eats animation frames
        targetEl.style.opacity = "0";
        rafId = window.requestAnimationFrame(() => {
          activeAnimRef.current?.cancel();
          targetEl.style.opacity = "";
          const anim = targetEl.animate(
            [
              { opacity: 0.01, transform: "translate3d(0, 14px, 0)" },
              { opacity: 1, transform: "translate3d(0, 0, 0)" },
            ],
            { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
          );
          activeAnimRef.current = anim;
          anim.onfinish = () => {
            if (activeAnimRef.current === anim) activeAnimRef.current = null;
            try {
              anim.cancel();
            } catch {}
          };
        });
      }
    }
    prevTabRef.current = nextKey;
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [activeTab]);

  return (
    <>
      {visitedTabs.map((tab) => {
        const isCurrent = tab === activeTab;
        return (
          <div
            key={tab}
            ref={(el) => {
              tabContainersRef.current[tab] = el;
            }}
            style={{ display: isCurrent ? "block" : "none", contain: "layout style" }}
            className={isCurrent ? enterClassName : undefined}
          >
            {renderTabComponent(tab)}
          </div>
        );
      })}
      {activeTab === null && (
        <div key={effectivePathname} className={enterClassName}>
          {children}
        </div>
      )}
    </>
  );
}
