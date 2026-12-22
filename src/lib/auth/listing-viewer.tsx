"use client";

import { createContext, type ReactNode } from "react";

type ListingViewer = {
  userId: string | null;
  isAdmin: boolean;
};

export const ListingViewerContext = createContext<ListingViewer>({ userId: null, isAdmin: false });

export function ListingViewerProvider({ viewer, children }: { viewer: ListingViewer; children: ReactNode }) {
  return <ListingViewerContext.Provider value={viewer}>{children}</ListingViewerContext.Provider>;
}
