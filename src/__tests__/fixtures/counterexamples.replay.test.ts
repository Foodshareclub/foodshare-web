/**
 * Counterexample Replay Regression Test
 *
 * Mechanism (kanban t_f8f09bf7, item 4): shrunk counterexamples found by the
 * fast-check property suites are committed as JSON fixtures under
 * src/__tests__/fixtures/counterexamples/ and replayed here, so a behaviour
 * that once broke a property (or that a property deliberately pinned) can
 * never regress silently.
 *
 * Workflow when a property suite fails:
 *   1. Take the counterexample fast-check prints (it is already shrunk).
 *   2. Reduce it to the smallest input that still reproduces the mismatch.
 *   3. Add it as <slug>.json in the fixtures directory with the schema below.
 *   4. Fix the production code (or, if production was right and the test was
 *      wrong, pin the production behaviour and say so in `note`).
 *
 * Fixture schema:
 *   {
 *     "id": string,            // unique slug, matches the file name
 *     "surface": "claim-reducer" | "geocoding-bounds" | "listing-validator",
 *     "foundBy": string,       // property file + property + fast-check seed
 *     "note": string,          // what the fixture pins and why
 *     "input": object,         // surface-specific recorded input
 *     "expected": object       // surface-specific expected outcome
 *   }
 *
 * This test discovers every *.json in the directory, validates the schema,
 * and replays each fixture against the live implementation.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { historyReducer } from "@/components/modals/publish-listing/utils";
import type { HistoryAction, HistoryReducerState } from "@/components/modals/publish-listing/types";
import {
  isValidCoordinates,
  parseLocationCookie,
  serializeLocationCookie,
  type ApproximateLocation,
} from "@/lib/location/approximate-location";
import { validateListing } from "@/constants/validation";

const FIXTURES_DIR = join(import.meta.dir, "counterexamples");

type Fixture = {
  id: string;
  surface: "claim-reducer" | "geocoding-bounds" | "listing-validator";
  foundBy: string;
  note: string;
  input: Record<string, unknown>;
  expected: Record<string, unknown>;
};

const loadFixtures = (): Fixture[] => {
  const files = readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();
  // The mechanism must never be vacuous: an empty directory means the
  // counterexample workflow was dropped, not that nothing was found.
  expect(files.length).toBeGreaterThan(0);
  return files.map((file) => {
    const fixture = JSON.parse(readFileSync(join(FIXTURES_DIR, file), "utf8")) as Fixture;
    expect(fixture.id, file).toBe(file.replace(/\.json$/, ""));
    expect(typeof fixture.foundBy, file).toBe("string");
    expect(typeof fixture.note, file).toBe("string");
    return fixture;
  });
};

const emptyState = { title: "", description: "" };
const initialState: HistoryReducerState = {
  past: [],
  present: emptyState,
  future: [],
};

const replayFixture = (fixture: Fixture): void => {
  const { id, surface, input, expected } = fixture;

  switch (surface) {
    case "claim-reducer": {
      const actions = input.actions as HistoryAction[];
      const state = actions.reduce((acc, action) => historyReducer(acc, action), initialState);
      expect(state).toEqual(expected as HistoryReducerState);
      return;
    }
    case "geocoding-bounds": {
      const mode = input.mode as string;
      const latitude = input.latitude as number;
      const longitude = input.longitude as number;
      if (mode === "cookie") {
        const location: ApproximateLocation = {
          latitude,
          longitude,
          source: input.source as ApproximateLocation["source"],
          approximate: input.approximate as boolean,
        };
        const parsed = parseLocationCookie(serializeLocationCookie(location));
        const want = expected.parsed as {
          latitude: number;
          longitude: number;
          source: ApproximateLocation["source"];
          approximate: boolean;
        } | null;
        if (want === null) {
          expect(parsed).toBeNull();
        } else {
          expect(parsed).not.toBeNull();
          expect(parsed?.latitude).toBe(want.latitude);
          expect(parsed?.longitude).toBe(want.longitude);
          expect(parsed?.source).toBe(want.source);
          expect(parsed?.approximate).toBe(want.approximate);
        }
        // Optional extra assertion the fixture may carry (e.g. the raw
        // bounds gate still rejecting the unrounded value).
        if (typeof expected.rawBoundsAccepts === "boolean") {
          expect(isValidCoordinates(latitude, longitude)).toBe(expected.rawBoundsAccepts);
        }
      } else if (mode === "raw-bounds") {
        expect(isValidCoordinates(latitude, longitude)).toBe(expected.valid as boolean);
      } else {
        throw new Error(`${id}: unknown geocoding-bounds mode "${mode}"`);
      }
      return;
    }
    case "listing-validator": {
      // expiresAt is relative to now so the fixture never ages out of the
      // 30-day window (validateListing computes it from its own new Date()).
      const expiresInDays = input.expiresInDays as number;
      const expiresAt = new Date(Date.now() + expiresInDays * 86_400_000);
      const result = validateListing(
        input.title as string,
        input.description as string,
        input.quantity as number,
        expiresAt,
      );
      expect(result.isValid).toBe(expected.isValid as boolean);
      expect(result.errors).toEqual(expected.errors as string[]);
      return;
    }
    default: {
      throw new Error(`${id}: unknown surface "${surface}"`);
    }
  }
};

describe("counterexample replay", () => {
  const fixtures = loadFixtures();

  it("every committed fixture replays against the live implementation", () => {
    for (const fixture of fixtures) {
      replayFixture(fixture);
    }
  });

  it("fixture ids are unique", () => {
    const ids = fixtures.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every fixture documents where it came from and what it pins", () => {
    for (const fixture of fixtures) {
      expect(fixture.foundBy.length).toBeGreaterThan(0);
      expect(fixture.note.length).toBeGreaterThan(0);
    }
  });
});
