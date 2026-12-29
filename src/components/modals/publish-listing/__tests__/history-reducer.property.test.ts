/**
 * Claim/Listing-Edit Reducer Property Tests (historyReducer)
 *
 * Route note (recorded on kanban t_f8f09bf7): the card's first candidate,
 * scoreClaimFusion (supabase/functions/_shared/claim-fusion.ts), does not
 * exist in the web tree — it is backend-only Deno code and was never vendored
 * into foodshare-web. src/lib/moderation-queue.ts likewise does not exist.
 * The claim-domain reducer that does exist on web is historyReducer, the
 * undo/redo reducer for the publish-listing (claim/edit listing) modal.
 *
 * Properties:
 *  1. Model-based: any action sequence matches an independent cursor model
 *     (states list + cursor) projected to past/present/future.
 *  2. Identity pins: SET with an unchanged payload, UNDO with empty past,
 *     and REDO with empty future all return the SAME state reference.
 *  3. Invariants over random sequences: past.length <= 20, future cleared
 *     by SET, CLEAR resets to empty.
 *  4. UNDO→REDO restores the pre-UNDO state exactly.
 *
 * Shrunk counterexamples found by these properties are stored under
 * src/__tests__/fixtures/counterexamples/ and replayed by
 * counterexamples.replay.test.ts.
 */

import { describe, expect, it } from "bun:test";

import * as fc from "fast-check";
import { historyReducer } from "@/components/modals/publish-listing/utils";
import type { HistoryAction, HistoryReducerState, HistoryState } from "@/components/modals/publish-listing/types";

const emptyState: HistoryState = { title: "", description: "" };

const initialState: HistoryReducerState = {
  past: [],
  present: emptyState,
  future: [],
};

/** Small payload alphabet so equal-payload SETs (the dedupe path) occur often. */
const payloadArbitrary: fc.Arbitrary<HistoryState> = fc.record({
  title: fc.string({
    unit: fc.constantFrom("a", "bb", ""),
    minLength: 0,
    maxLength: 2,
  }),
  description: fc.string({
    unit: fc.constantFrom("x", "yy", ""),
    minLength: 0,
    maxLength: 2,
  }),
});

const actionArbitrary: fc.Arbitrary<HistoryAction> = fc.oneof(
  // SET listed twice to weight it against the navigation actions.
  payloadArbitrary.map((payload) => ({ type: "SET" as const, payload })),
  payloadArbitrary.map((payload) => ({ type: "SET" as const, payload })),
  fc.constant({ type: "UNDO" as const }),
  fc.constant({ type: "REDO" as const }),
  fc.constant({ type: "CLEAR" as const }),
);

/**
 * Independent reference model: a chronological list of visited states plus a
 * cursor, deliberately formulated differently from the reducer's
 * past/present/future triple.
 *
 * - SET p: no-op iff p equals the current state; else drop the redo tail,
 *   append p, keep at most the 21 newest entries (20 past + present).
 * - UNDO: cursor back one (no-op at the start).
 * - REDO: cursor forward one (no-op at the end).
 * - CLEAR: reset to a single empty state.
 *
 * Projection: past = states before the cursor, present = states[cursor],
 * future = states after the cursor, most recent first (the reducer's order).
 */
type Model = { states: HistoryState[]; cursor: number };

const modelApply = (model: Model, action: HistoryAction): Model => {
  const current = model.states[model.cursor];
  switch (action.type) {
    case "SET": {
      const p = action.payload;
      if (p.title === current.title && p.description === current.description) {
        return model;
      }
      let states = [...model.states.slice(0, model.cursor + 1), p];
      if (states.length > 21) states = states.slice(-21);
      return { states, cursor: states.length - 1 };
    }
    case "UNDO":
      return model.cursor === 0 ? model : { states: model.states, cursor: model.cursor - 1 };
    case "REDO":
      return model.cursor === model.states.length - 1 ? model : { states: model.states, cursor: model.cursor + 1 };
    case "CLEAR":
      return { states: [emptyState], cursor: 0 };
  }
};

const modelProject = (model: Model): HistoryReducerState => ({
  past: model.states.slice(0, model.cursor),
  present: model.states[model.cursor],
  // The states after the cursor are already in the reducer's future order:
  // UNDO pushes the departed state to the FRONT of future, and states are
  // visited chronologically, so future = states.slice(cursor+1) as-is.
  // (Reversing this slice was caught by property 1's own counterexample.)
  future: model.states.slice(model.cursor + 1),
});

describe("historyReducer properties", () => {
  /**
   * Property 1 (model-based): for every random action sequence, the reducer's
   * state after each step equals the independent model's projection.
   */
  it("Property 1: matches the cursor model on random action sequences", () => {
    fc.assert(
      fc.property(fc.array(actionArbitrary, { minLength: 1, maxLength: 40 }), (actions) => {
        let model: Model = { states: [emptyState], cursor: 0 };
        let state = initialState;
        for (const action of actions) {
          state = historyReducer(state, action);
          model = modelApply(model, action);
          expect(state).toEqual(modelProject(model));
        }
      }),
      { numRuns: 200 },
    );
  });

  /**
   * Property 2: no-op transitions return the identical state reference —
   * SET with an unchanged payload, UNDO with empty past, REDO with empty
   * future. A copy would still satisfy toEqual; reference identity is the
   * contract the hook relies on for canUndo/canRedo stability.
   */
  it("Property 2: no-op actions return the same state reference", () => {
    fc.assert(
      fc.property(payloadArbitrary, fc.array(actionArbitrary, { maxLength: 10 }), (payload, prefix) => {
        // Reach an arbitrary state via the prefix, then pin each no-op.
        let state = prefix.reduce((s, a) => historyReducer(s, a), initialState);

        // SET with the current payload is a no-op.
        const samePayload: HistoryAction = {
          type: "SET",
          payload: { ...state.present },
        };
        expect(historyReducer(state, samePayload)).toBe(state);

        // UNDO with empty past is a no-op.
        if (state.past.length === 0) {
          expect(historyReducer(state, { type: "UNDO" })).toBe(state);
        }

        // REDO with empty future is a no-op.
        if (state.future.length === 0) {
          expect(historyReducer(state, { type: "REDO" })).toBe(state);
        }
      }),
      { numRuns: 100 },
    );
  });

  /**
   * Property 3: structural invariants hold over random sequences — the past
   * stack never exceeds 20 entries, a changing SET always clears the future,
   * and CLEAR resets to the empty state.
   */
  it("Property 3: past cap, SET clears future, CLEAR resets", () => {
    fc.assert(
      fc.property(fc.array(actionArbitrary, { minLength: 1, maxLength: 60 }), (actions) => {
        let state = initialState;
        for (const action of actions) {
          const before = state;
          state = historyReducer(state, action);

          expect(state.past.length).toBeLessThanOrEqual(20);

          if (
            action.type === "SET" &&
            (action.payload.title !== before.present.title || action.payload.description !== before.present.description)
          ) {
            expect(state.future).toEqual([]);
            expect(state.present).toEqual(action.payload);
          }

          if (action.type === "CLEAR") {
            expect(state).toEqual({
              past: [],
              present: emptyState,
              future: [],
            });
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  /**
   * Property 4: UNDO followed by REDO restores the pre-UNDO state exactly,
   * for any pair of distinct payloads applied on top of any reachable state.
   */
  it("Property 4: UNDO→REDO round-trip restores state", () => {
    fc.assert(
      fc.property(fc.array(actionArbitrary, { maxLength: 10 }), payloadArbitrary, payloadArbitrary, (prefix, a, b) => {
        fc.pre(a.title !== b.title || a.description !== b.description);
        const base = prefix.reduce((s, action) => historyReducer(s, action), initialState);
        const afterA = historyReducer(base, { type: "SET", payload: a });
        const afterB = historyReducer(afterA, { type: "SET", payload: b });
        // afterB.past is non-empty (it holds at least `afterA.present`),
        // so UNDO is guaranteed to move.
        const undone = historyReducer(afterB, { type: "UNDO" });
        expect(undone.present).toEqual(a);
        const redone = historyReducer(undone, { type: "REDO" });
        expect(redone).toEqual(afterB);
      }),
      { numRuns: 100 },
    );
  });

  /**
   * Property 5: the 20-entry cap is exactly reached (not merely bounded) by
   * 21+ distinct SETs, and the oldest entries are the ones dropped.
   */
  it("Property 5: past caps at 20 dropping oldest first", () => {
    fc.assert(
      fc.property(fc.array(payloadArbitrary, { minLength: 21, maxLength: 30 }), (payloads) => {
        // Force distinct consecutive payloads so every SET moves.
        const distinct = payloads.map((p, i) => ({
          title: `${p.title}${i}`,
          description: p.description,
        }));
        let state = initialState;
        for (const payload of distinct) {
          state = historyReducer(state, { type: "SET", payload });
        }
        expect(state.past.length).toBe(20);
        expect(state.present).toEqual(distinct[distinct.length - 1]);
        // The most recent 20 past entries survive, in order.
        expect(state.past).toEqual(distinct.slice(-21, -1));
      }),
      { numRuns: 50 },
    );
  });
});
