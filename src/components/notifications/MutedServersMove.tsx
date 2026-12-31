"use client";

import { useEffect } from "react";
import { moveLegacyMutedServers } from "./legacyMutedServers";

/** On the first page load in a browser that still holds the old browser-only mute list, moves it to the person's account. It renders nothing. */
export default function MutedServersMove() {
  useEffect(() => {
    void moveLegacyMutedServers();
  }, []);

  return null;
}
