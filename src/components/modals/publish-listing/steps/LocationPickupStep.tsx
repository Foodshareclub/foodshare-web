"use client";

import { RequiredStar } from "@/components/requiredStar/RequiredStar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Clock, MapPin, Tag, Train } from "lucide-react";
import type React from "react";
import { CollapsibleSection, TagInput } from "../components";
import { MAX_TAGS, dietaryOptions } from "../constants";

interface LocationPickupStepProps {
  address: string;
  onAddressChange: (address: string) => void;
  time: string;
  onTimeChange: (time: string) => void;
  metroStation: string;
  onMetroStationChange: (metroStation: string) => void;
  tags: string[];
  onTagsChange: React.Dispatch<React.SetStateAction<string[]>>;
  dietary: string[];
  onDietaryToggle: (option: string) => void;
  showAddressError?: boolean;
  isLocating?: boolean;
  hasCoordinates?: boolean;
  onLocateMe?: () => void;
}

const LOCATION_STEP_COPY = {
  useCurrentLocation: "Use my location",
  locating: "Locating...",
  locationPinned: "GPS pinned",
} as const;

export function LocationPickupStep({
  address,
  onAddressChange,
  time,
  onTimeChange,
  metroStation,
  onMetroStationChange,
  tags,
  onTagsChange,
  dietary,
  onDietaryToggle,
  showAddressError,
  isLocating = false,
  hasCoordinates = false,
  onLocateMe,
}: LocationPickupStepProps) {
  return (
    <div className="space-y-4">
      {/* Pickup Location */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label className="flex items-center gap-1">
            Pickup Location
            <RequiredStar />
          </Label>
          <div className="flex items-center gap-2">
            {hasCoordinates && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <MapPin className="h-3 w-3" aria-hidden="true" />
                {LOCATION_STEP_COPY.locationPinned}
              </span>
            )}
            {onLocateMe && (
              <button
                type="button"
                onClick={onLocateMe}
                disabled={isLocating}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-border/80 bg-background/80 px-2.5 text-xs font-medium text-foreground hover:bg-muted/60 disabled:opacity-50"
              >
                <MapPin className="h-3 w-3 text-brand" aria-hidden="true" />
                <span>{isLocating ? LOCATION_STEP_COPY.locating : LOCATION_STEP_COPY.useCurrentLocation}</span>
              </button>
            )}
          </div>
        </div>
        <div className="relative">
          <MapPin className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={address}
            onChange={(e) => onAddressChange(e.target.value)}
            placeholder="Address or general area..."
            className={`ps-9 ${showAddressError ? "border-destructive" : ""}`}
          />
        </div>
      </div>

      {/* Pickup Availability Times & Transport */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs">Pickup Times</Label>
          <div className="relative">
            <Clock className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={time}
              onChange={(e) => onTimeChange(e.target.value)}
              placeholder="e.g. Weekdays 5-8pm"
              className="ps-9"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs">Nearest Transit</Label>
          <div className="relative">
            <Train className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={metroStation}
              onChange={(e) => onMetroStationChange(e.target.value)}
              placeholder="e.g. Central Station"
              className="ps-9"
            />
          </div>
        </div>
      </div>

      {/* Dietary Badges & Tags */}
      <CollapsibleSection
        title="Dietary & Search Tags"
        icon={<Tag className="h-4 w-4 text-muted-foreground" />}
        defaultOpen={false}
      >
        <div className="space-y-3 pt-2">
          {/* Dietary Options */}
          <div className="space-y-1.5">
            <Label className="text-xs">Dietary Info</Label>
            <div className="flex flex-wrap gap-1.5">
              {dietaryOptions.map((opt) => {
                const isSelected = dietary.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onDietaryToggle(opt.id)}
                    className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                      isSelected
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted hover:bg-muted/80 text-muted-foreground"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tags */}
          <div className="space-y-1.5">
            <Label className="text-xs">
              Search Tags ({tags.length}/{MAX_TAGS})
            </Label>
            <TagInput tags={tags} onTagsChange={onTagsChange} maxTags={MAX_TAGS} />
          </div>
        </div>
      </CollapsibleSection>
    </div>
  );
}
