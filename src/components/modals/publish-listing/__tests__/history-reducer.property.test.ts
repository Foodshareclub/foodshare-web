/**
 * Property tests for the listing publish-flow history reducer.
 */

import { describe, it } from "bun:test";
import * as fc from "fast-check";
import { assertProperty } from "@/lib/testing/property";
import { historyReducer } from "../utils";
import type { HistoryAction, HistoryReducerState, HistoryState } from "../types";

const historyState: fc.Arbitrary<HistoryState> = fc.record({
  title: fc.string({ maxLength: 40 }),
  description: fc.string({ maxLength: 80 }),
});

const historyAction: fc.Arbitrary<HistoryAction> = fc.oneof(
  historyState.map((payload) => ({ type: "SET", payload }) as const),
  fc.constant({ type: "UNDO" } as const),
  fc.constant({ type: "REDO" } as const),
  fc.constant({ type: "CLEAR" } as const),
);

const reducerState: fc.Arbitrary<HistoryReducerState> = fc.record({
  past: fc.array(historyState, { maxLength: 25 }),
  present: historyState,
  future: fc.array(historyState, { maxLength: 25 }),
});

const initial: HistoryReducerState = {
  past: [],
  present: { title: "", description: "" },
  future: [],
};

describe("historyReducer properties", () => {
  it("caps the undo stack at 20 entries", async () => {
    await assertProperty(
      fc.property(
        fc.array(historyState, { minLength: 1, maxLength: 60 }),
        fc.array(historyState, { maxLength: 5 }),
        (presentStates, futureStates) => {
          let state: HistoryReducerState = {
            past: [],
            present: { title: "", description: "" },
            future: futureStates,
          };
          for (const payload of presentStates) {
            state = historyReducer(state, { type: "SET", payload });
          }
          return state.past.length <= 20;
        },
      ),
      { name: "historyReducer:undo-stack-cap" },
    );
  });

  it("SET with the current value returns the same state reference", async () => {
    await assertProperty(
      fc.property(reducerState, (state) => {
        return historyReducer(state, { type: "SET", payload: state.present }) === state;
      }),
      { name: "historyReducer:set-same-is-identity" },
    );
  });

  it("SET with a new value clears redo and pushes the old value", async () => {
    await assertProperty(
      fc.property(reducerState, historyState, (state, payload) => {
        if (state.present.title === payload.title && state.present.description === payload.description) {
          return true;
        }
        const next = historyReducer(state, { type: "SET", payload });
        return (
          next.present === payload &&
          next.future.length === 0 &&
          next.past.length === Math.min(20, state.past.length + 1) &&
          next.past[next.past.length - 1] === state.present &&
          next.past.slice(0, -1).every((entry, index) => entry === state.past[index])
        );
      }),
      { name: "historyReducer:set-pushes-and-clears-redo" },
    );
  });

  it("UNDO then REDO is an identity when the past is non-empty", async () => {
    await assertProperty(
      fc.property(
        reducerState.filter((state) => state.past.length > 0),
        (state) => {
          const undone = historyReducer(state, { type: "UNDO" });
          const redone = historyReducer(undone, { type: "REDO" });
          return (
            redone.present === state.present &&
            redone.past.length === state.past.length &&
            redone.future.length === state.future.length &&
            redone.past.every((entry, index) => entry === state.past[index]) &&
            redone.future.every((entry, index) => entry === state.future[index])
          );
        },
      ),
      { name: "historyReducer:undo-redo-roundtrip" },
    );
  });

  it("REDO then UNDO is an identity when the future is non-empty", async () => {
    await assertProperty(
      fc.property(
        reducerState.filter((state) => state.future.length > 0),
        (state) => {
          const redone = historyReducer(state, { type: "REDO" });
          const undone = historyReducer(redone, { type: "UNDO" });
          return (
            undone.present === state.present &&
            undone.past.length === state.past.length &&
            undone.future.length === state.future.length &&
            undone.past.every((entry, index) => entry === state.past[index]) &&
            undone.future.every((entry, index) => entry === state.future[index])
          );
        },
      ),
      { name: "historyReducer:redo-undo-roundtrip" },
    );
  });

  it("UNDO/REDO on empty stacks is an identity", async () => {
    await assertProperty(
      fc.property(reducerState, (state) => {
        const withoutPast = { ...state, past: [] };
        const withoutFuture = { ...state, future: [] };
        return (
          historyReducer(withoutPast, { type: "UNDO" }) === withoutPast &&
          historyReducer(withoutFuture, { type: "REDO" }) === withoutFuture
        );
      }),
      { name: "historyReducer:empty-stack-identity" },
    );
  });

  it("CLEAR resets every stack and the present value", async () => {
    await assertProperty(
      fc.property(reducerState, (state) => {
        const cleared = historyReducer(state, { type: "CLEAR" });
        return (
          cleared.past.length === 0 &&
          cleared.future.length === 0 &&
          cleared.present.title === "" &&
          cleared.present.description === ""
        );
      }),
      { name: "historyReducer:clear-resets" },
    );
  });

  it("keeps every state reachable from the initial state well-formed", async () => {
    await assertProperty(
      fc.property(fc.array(historyAction, { maxLength: 80 }), (actions) => {
        let state = initial;
        for (const action of actions) {
          state = historyReducer(state, action);
          if (state.past.length > 20) return false;
          if (state.present.title === undefined || state.present.description === undefined) return false;
        }
        return true;
      }),
      { name: "historyReducer:reachable-state-invariants" },
    );
  });
});
