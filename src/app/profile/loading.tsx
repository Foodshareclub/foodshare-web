/**
 * Profile Settings Loading Component
 * Matches ProfileSettingsSkeleton from page.tsx
 */
const PROFILE_SETTINGS_CARD_SKELETON_KEYS = ["a", "b"] as const;

export default function Loading() {
  return (
    <div className="min-h-screen bg-muted/30 dark:bg-background">
      <div className="container mx-auto max-w-6xl pt-24 pb-12 px-4">
        {/* Profile Header Card Skeleton */}
        <div className="mb-8">
          <div className="glass rounded-xl p-6">
            <div className="flex items-center gap-4">
              <div className="h-20 w-20 rounded-full bg-muted animate-pulse motion-reduce:animate-none" />
              <div className="flex-1 space-y-2">
                <div className="h-6 w-48 bg-muted animate-pulse motion-reduce:animate-none rounded" />
                <div className="h-4 w-32 bg-muted animate-pulse motion-reduce:animate-none rounded" />
              </div>
            </div>
          </div>
        </div>

        {/* Settings Cards Grid Skeleton */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {PROFILE_SETTINGS_CARD_SKELETON_KEYS.map((k) => (
            <div key={k} className="glass rounded-xl p-6">
              <div className="flex items-start gap-4">
                <div className="h-12 w-12 bg-muted animate-pulse motion-reduce:animate-none rounded-lg" />
                <div className="flex-1 space-y-2">
                  <div className="h-5 w-32 bg-muted animate-pulse motion-reduce:animate-none rounded" />
                  <div className="h-4 w-48 bg-muted animate-pulse motion-reduce:animate-none rounded" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
