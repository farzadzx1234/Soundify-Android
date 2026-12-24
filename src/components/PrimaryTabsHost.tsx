"use client";

import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import HomePage from "@/app/page";

const ExplorePage = dynamic(() => import("@/app/explore/page"), { ssr: false });
const SearchPage = dynamic(() => import("@/app/search/page"), { ssr: false });
const LibraryPage = dynamic(() => import("@/app/library/page"), { ssr: false });
const SettingsPage = dynamic(() => import("@/app/settings/page"), { ssr: false });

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

const TabPane = React.memo(
  function TabPane({
    tab,
    active,
    enterClassName,
  }: {
    tab: PrimaryTabRoute;
    active: boolean;
    enterClassName: string;
  }) {
    return (
      <div
        style={{
          display: active ? "block" : "none",
          contain: active ? "layout style" : "strict",
        }}
        className={active ? enterClassName : undefined}
      >
        {renderTabComponent(tab)}
      </div>
    );
  },
  (prev, next) => prev.active === next.active && !next.active,
);

const MAX_MOUNTED_TABS = 3;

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

  // Keep Home ("/") warm plus the most recently used secondary tabs (max 3 mounted)
  if (activeTab && visitedTabs[visitedTabs.length - 1] !== activeTab) {
    const nextOrder: PrimaryTabRoute[] = [
      ...visitedTabs.filter((t) => t !== activeTab),
      activeTab,
    ];
    if (nextOrder.length > MAX_MOUNTED_TABS) {
      const oldestNonHomeIdx = nextOrder.findIndex((t) => t !== "/" && t !== activeTab);
      if (oldestNonHomeIdx >= 0) {
        nextOrder.splice(oldestNonHomeIdx, 1);
      } else {
        nextOrder.shift();
      }
    }
    setVisitedTabs(nextOrder);
  }

  const scrollPositionsRef = useRef<Record<string, number>>({});
  const prevTabRef = useRef<string | null>(activeTab);

  useLayoutEffect(() => {
    if (typeof window === "undefined") return;
    const prevKey = prevTabRef.current;
    const nextKey = activeTab;
    if (prevKey && prevKey !== nextKey) {
      scrollPositionsRef.current[prevKey] = window.scrollY;
    }
    if (nextKey && prevKey !== nextKey) {
      const savedY = scrollPositionsRef.current[nextKey] ?? 0;
      window.scrollTo({ top: savedY, behavior: "auto" });
    }
    prevTabRef.current = nextKey;
  }, [activeTab]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onTabReselect = () => {
      if (activeTab) {
        scrollPositionsRef.current[activeTab] = 0;
      }
      const prefersReduced =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollTo({ top: 0, behavior: prefersReduced ? "auto" : "smooth" });
    };
    window.addEventListener("soundify-tab-reselect", onTabReselect);
    return () => window.removeEventListener("soundify-tab-reselect", onTabReselect);
  }, [activeTab]);

  // Quietly warm secondary tab chunks after cold launch settles so tab switches remain instant
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;
    const tabs = [
      () => import("@/app/library/page"),
      () => import("@/app/search/page"),
      () => import("@/app/explore/page"),
      () => import("@/app/settings/page"),
    ];
    const warmTabs = () => {
      if (cancelled) return;
      if (document.hidden) return;
      const load = tabs.shift();
      if (load) void load().catch(() => undefined).finally(() => {
        if (!cancelled && tabs.length) window.setTimeout(warmTabs, 500);
      });
    };
    const timer = window.setTimeout(() => {
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
        .requestIdleCallback;
      if (typeof ric === "function") {
        ric.call(window, warmTabs, { timeout: 2000 });
      } else {
        warmTabs();
      }
    }, 2800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <>
      {visitedTabs.map((tab) => (
        <TabPane
          key={tab}
          tab={tab}
          active={tab === activeTab}
          enterClassName={enterClassName}
        />
      ))}
      {activeTab === null && (
        <div key={effectivePathname} className={enterClassName}>
          {children}
        </div>
      )}
    </>
  );
}
