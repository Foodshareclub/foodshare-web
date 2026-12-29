"use client";

import { WifiOff } from "lucide-react";
import { useEffect, useState } from "react";

export function OfflineIndicator() {
  // Only an explicit `false` counts as offline: the server runtime defines a
  // `navigator` without `onLine` (undefined), and `!undefined` would render the
  // indicator during SSR and mismatch the client on hydration.
  const [isOffline, setIsOffline] = useState(() => typeof navigator !== "undefined" && navigator.onLine === false);

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  if (!isOffline) return null;

  return (
    <output
      className="fixed bottom-4 start-4 bg-destructive text-destructive-foreground px-4 py-2 rounded-lg flex items-center gap-2 z-50 shadow-lg animate-in slide-in-from-bottom-2"
      aria-live="polite"
    >
      <WifiOff className="h-4 w-4" aria-hidden="true" />
      <span className="text-sm font-medium">You&apos;re offline</span>
    </output>
  );
}
