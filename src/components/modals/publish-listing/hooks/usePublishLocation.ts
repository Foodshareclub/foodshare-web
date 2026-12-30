"use client";

import { fetchUserAddress } from "@/app/actions/profile";
import type { Coordinates } from "@/store/zustand/useUIStore";
import type { InitialProductStateType } from "@/types/product.types";
import { useEffect, useState } from "react";

interface UsePublishLocationOptions {
  isOpen: boolean;
  userId?: string;
  product?: InitialProductStateType;
  userLocation: Coordinates | null;
}

interface UsePublishLocationReturn {
  userSavedAddress: string;
  isLocating: boolean;
  setIsLocating: React.Dispatch<React.SetStateAction<boolean>>;
  setGpsCoordinates: React.Dispatch<React.SetStateAction<{ latitude: number; longitude: number } | null>>;
  resolvedCoordinates: { latitude: number; longitude: number } | null;
}

export function usePublishLocation({
  isOpen,
  userId,
  product,
  userLocation,
}: UsePublishLocationOptions): UsePublishLocationReturn {
  const [userSavedAddress, setUserSavedAddress] = useState<string>("");

  const [isLocating, setIsLocating] = useState(false);
  const [gpsCoordinates, setGpsCoordinates] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);
  const [profileCoordinates, setProfileCoordinates] = useState<{
    latitude: number;
    longitude: number;
  } | null>(null);

  useEffect(() => {
    if (isOpen && userId && !product) {
      fetchUserAddress()
        .then((result) => {
          if (!result?.success || !result.data) return;
          if (result.data.generated_full_address) {
            setUserSavedAddress(result.data.generated_full_address);
          }
          if (Number.isFinite(result.data.lat) && Number.isFinite(result.data.long)) {
            setProfileCoordinates({
              latitude: Number(result.data.lat),
              longitude: Number(result.data.long),
            });
          }
        })
        .catch(() => {});
    }
  }, [isOpen, userId, product]);

  const resolvedCoordinates =
    gpsCoordinates ??
    (userLocation?.latitude !== undefined && userLocation?.longitude !== undefined
      ? { latitude: userLocation.latitude, longitude: userLocation.longitude }
      : profileCoordinates);

  return {
    userSavedAddress,
    isLocating,
    setIsLocating,
    setGpsCoordinates,
    resolvedCoordinates,
  };
}
