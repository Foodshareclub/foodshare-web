import { WifiOff } from "lucide-react";
import { RetryButton } from "./RetryButton";

export const metadata = {
  title: "Offline - FoodShare",
  description: "You are currently offline. Check your internet connection.",
};

export default function OfflinePage() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-center">
      <div className="w-full max-w-md rounded-2xl border border-border/80 bg-card p-8 shadow-sm">
        <WifiOff className="mx-auto mb-4 h-14 w-14 text-muted-foreground" aria-hidden="true" />
        <h1 className="mb-2 text-2xl font-bold text-foreground [text-wrap:balance]">You&apos;re offline</h1>
        <p className="mb-6 text-sm text-muted-foreground [text-wrap:pretty]">
          It looks like you&apos;ve lost your internet connection. Some features may be unavailable until you&apos;re
          back online.
        </p>
        <RetryButton />
      </div>
    </div>
  );
}
