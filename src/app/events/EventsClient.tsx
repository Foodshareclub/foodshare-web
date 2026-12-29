"use client";

/**
 * Community events surface (t_34fb71eb): the volunteer-coordination feed.
 *
 * Lists org-hosted volunteer shifts and pickup windows with going-counts and
 * the caller's own RSVP state, and offers org owners/admins a create form
 * (rendered only where the backend RLS write policy would succeed). All
 * mutations go through the server actions in @/app/actions/events under the
 * caller's session; the backend remains the authority.
 */

import { createCommunityEvent, setEventRsvp } from "@/app/actions/events";
import { Button } from "@/components/ui/button";
import type { CommunityEventFeedRow, CommunityEventType, EventRsvpResponse } from "@/lib/data/community-events";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";

const EVENT_TYPE_KEYS: Record<CommunityEventType, string> = {
  volunteer_shift: "type_volunteer_shift",
  pickup_window: "type_pickup_window",
  other: "type_other",
};

const RSVP_KEYS: Record<EventRsvpResponse, string> = {
  going: "rsvp_going",
  not_going: "rsvp_not_going",
  waitlist: "rsvp_waitlist",
};

function formatWhen(iso: string, locale?: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

interface EventsClientProps {
  initialEvents: CommunityEventFeedRow[];
  initialError: string | null;
  manageableOrgs: { id: string; name: string }[];
}

export function EventsClient({ initialEvents, initialError, manageableOrgs }: EventsClientProps) {
  const t = useTranslations("Events");
  const router = useRouter();
  const [events, setEvents] = useState(initialEvents);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(initialError ? "load_error" : null);
  const [isPending, startTransition] = useTransition();

  // Create-form state (org admins only).
  const [showForm, setShowForm] = useState(false);
  const [formOrg, setFormOrg] = useState(manageableOrgs[0]?.id ?? "");
  const [formTitle, setFormTitle] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formType, setFormType] = useState<CommunityEventType>("volunteer_shift");
  const [formLocation, setFormLocation] = useState("");
  const [formAddress, setFormAddress] = useState("");
  const [formStarts, setFormStarts] = useState("");
  const [formEnds, setFormEnds] = useState("");
  const [formCapacity, setFormCapacity] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const sortedEvents = useMemo(() => [...events].sort((a, b) => a.starts_at.localeCompare(b.starts_at)), [events]);

  function applyRsvp(eventId: string, response: EventRsvpResponse | null) {
    setPendingId(eventId);
    setStatus(null);
    startTransition(async () => {
      const result = await setEventRsvp(eventId, response);
      setPendingId(null);
      if (!result.success) {
        setStatus(result.error ?? "rsvp_failed");
        return;
      }
      // Reflect the caller's own change immediately; counts refresh on the
      // server revalidation that follows.
      setEvents((prev) =>
        prev.map((event) =>
          event.id === eventId
            ? {
                ...event,
                my_response: response,
                going_count:
                  response === "going" && event.my_response !== "going"
                    ? event.going_count + 1
                    : response !== "going" && event.my_response === "going"
                      ? Math.max(0, event.going_count - 1)
                      : event.going_count,
              }
            : event,
        ),
      );
      router.refresh();
    });
  }

  function submitCreate() {
    setFormError(null);
    startTransition(async () => {
      const result = await createCommunityEvent({
        organizationId: formOrg,
        title: formTitle,
        description: formDescription || undefined,
        eventType: formType,
        locationName: formLocation || undefined,
        address: formAddress || undefined,
        startsAt: formStarts ? new Date(formStarts).toISOString() : "",
        endsAt: formEnds ? new Date(formEnds).toISOString() : undefined,
        capacity: formCapacity ? Number(formCapacity) : undefined,
      });
      if (!result.success) {
        setFormError(result.error ?? "create_failed");
        return;
      }
      setShowForm(false);
      setFormTitle("");
      setFormDescription("");
      setFormLocation("");
      setFormAddress("");
      setFormStarts("");
      setFormEnds("");
      setFormCapacity("");
      router.refresh();
    });
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-foreground">{t("title")}</h1>
          <p className="mt-1 text-muted-foreground">{t("subtitle")}</p>
        </div>
        {manageableOrgs.length > 0 && (
          <Button onClick={() => setShowForm((v) => !v)} disabled={isPending}>
            {showForm ? t("create_cancel") : t("create_title")}
          </Button>
        )}
      </div>

      {status === "load_error" && (
        <p role="alert" className="mb-4 text-sm text-destructive">
          {t("load_error")}
        </p>
      )}
      {status && status !== "load_error" && (
        <p role="alert" className="mb-4 text-sm text-destructive">
          {t("action_failed")}
        </p>
      )}

      {showForm && manageableOrgs.length > 0 && (
        <form
          className="mb-8 space-y-3 rounded-2xl border bg-card p-4"
          onSubmit={(e) => {
            e.preventDefault();
            submitCreate();
          }}
        >
          <h2 className="text-lg font-semibold text-foreground">{t("create_heading")}</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t("create_org")}</span>
              <select
                className="rounded-md border bg-background px-2 py-1"
                value={formOrg}
                onChange={(e) => setFormOrg(e.target.value)}
              >
                {manageableOrgs.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t("create_type")}</span>
              <select
                className="rounded-md border bg-background px-2 py-1"
                value={formType}
                onChange={(e) => setFormType(e.target.value as CommunityEventType)}
              >
                {(Object.keys(EVENT_TYPE_KEYS) as CommunityEventType[]).map((type) => (
                  <option key={type} value={type}>
                    {t(EVENT_TYPE_KEYS[type])}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm md:col-span-2">
              <span className="text-muted-foreground">{t("create_title_field")}</span>
              <input
                className="rounded-md border bg-background px-2 py-1"
                value={formTitle}
                maxLength={200}
                required
                onChange={(e) => setFormTitle(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm md:col-span-2">
              <span className="text-muted-foreground">{t("create_desc")}</span>
              <textarea
                className="rounded-md border bg-background px-2 py-1"
                rows={2}
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t("create_location")}</span>
              <input
                className="rounded-md border bg-background px-2 py-1"
                value={formLocation}
                onChange={(e) => setFormLocation(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t("create_address")}</span>
              <input
                className="rounded-md border bg-background px-2 py-1"
                value={formAddress}
                onChange={(e) => setFormAddress(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t("create_starts")}</span>
              <input
                type="datetime-local"
                className="rounded-md border bg-background px-2 py-1"
                value={formStarts}
                required
                onChange={(e) => setFormStarts(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t("create_ends")}</span>
              <input
                type="datetime-local"
                className="rounded-md border bg-background px-2 py-1"
                value={formEnds}
                onChange={(e) => setFormEnds(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t("create_capacity")}</span>
              <input
                type="number"
                min={1}
                className="rounded-md border bg-background px-2 py-1"
                value={formCapacity}
                onChange={(e) => setFormCapacity(e.target.value)}
              />
            </label>
          </div>
          {formError && (
            <p role="alert" className="text-sm text-destructive">
              {t(`error_${formError}`) === `error_${formError}` ? formError : t(`error_${formError}`)}
            </p>
          )}
          <Button type="submit" disabled={isPending || !formOrg || !formStarts}>
            {t("create_submit")}
          </Button>
        </form>
      )}

      {sortedEvents.length === 0 ? (
        <p className="rounded-2xl border bg-card p-6 text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {sortedEvents.map((event) => {
            const full = event.capacity !== null && event.going_count >= event.capacity;
            return (
              <li key={event.id} className="rounded-2xl border bg-card p-4">
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-lg font-semibold text-foreground">{event.title}</h2>
                  <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    {t(EVENT_TYPE_KEYS[event.event_type])}
                  </span>
                </div>
                {event.description && <p className="mt-1 text-sm text-muted-foreground">{event.description}</p>}
                <dl className="mt-3 space-y-1 text-sm text-muted-foreground">
                  <div>
                    <dt className="inline font-medium text-foreground">{t("starts_label")}: </dt>
                    <dd className="inline">{formatWhen(event.starts_at)}</dd>
                  </div>
                  {event.location_name && (
                    <div>
                      <dt className="inline font-medium text-foreground">{t("location_label")}: </dt>
                      <dd className="inline">{event.location_name}</dd>
                    </div>
                  )}
                  <div>
                    <dt className="inline font-medium text-foreground">{t("going_count")}: </dt>
                    <dd className="inline">
                      {event.going_count}
                      {event.capacity !== null && ` / ${event.capacity}`}
                      {full && ` · ${t("full")}`}
                    </dd>
                  </div>
                </dl>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(["going", "not_going", "waitlist"] as EventRsvpResponse[]).map((response) => {
                    const active = event.my_response === response;
                    return (
                      <Button
                        key={response}
                        size="sm"
                        variant={active ? "default" : "outline"}
                        disabled={pendingId === event.id || isPending}
                        onClick={() => applyRsvp(event.id, active ? null : response)}
                      >
                        {t(RSVP_KEYS[response])}
                      </Button>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
