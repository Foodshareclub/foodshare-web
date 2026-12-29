import { EventsClient } from "./EventsClient";
import { Skeleton } from "@/components/ui/skeleton";
import { getCommunityEventsFeed, getManageableOrganizations } from "@/lib/data/community-events";
import { generatePageMetadata } from "@/lib/metadata";
import { Suspense } from "react";

export const metadata = generatePageMetadata({
  title: "Community Events",
  description:
    "Volunteer shifts and pickup windows hosted by FoodShare organisations — see what is happening near you and RSVP.",
  keywords: ["volunteer", "events", "pickup window", "food sharing", "community"],
  path: "/events",
});

function EventsSkeleton() {
  return (
    <div className="container mx-auto px-4 py-8">
      <Skeleton className="h-10 w-64 mb-2" />
      <Skeleton className="h-6 w-96 mb-8" />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {["a", "b", "c", "d"].map((k) => (
          <Skeleton key={k} className="h-40 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}

async function EventsContent() {
  // Initial render is server-side so the feed is in the HTML; RSVP and the
  // create form hydrate interactively against the same server actions.
  // The feed read is cached in the data layer ('use cache'); the org list is
  // user-scoped and stays request-scoped, and this boundary keeps the
  // cookie-bound read out of the route's static shell.
  const [feed, manageableOrgs] = await Promise.all([
    getCommunityEventsFeed({ limit: 50 }),
    getManageableOrganizations(),
  ]);

  return <EventsClient initialEvents={feed.events} initialError={feed.error} manageableOrgs={manageableOrgs} />;
}

export default function EventsPage() {
  return (
    <Suspense fallback={<EventsSkeleton />}>
      <EventsContent />
    </Suspense>
  );
}
