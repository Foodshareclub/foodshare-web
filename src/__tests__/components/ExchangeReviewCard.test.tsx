/**
 * ExchangeReviewCard — t_b20bf230 (blind-reveal flow)
 *
 * Renders the three review surfaces (prompt / waiting / revealed) and the
 * duplicate-submit acceptance path (409 CONFLICT → refetch → already-reviewed
 * state). Server actions and next-intl are mocked; the card's own state
 * machine is what's under test.
 */

import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const USER = "user-1";
const OTHER = "user-2";
const ROOM = "3f7b9c1e-2a4d-4e6f-8a1b-2c3d4e5f6a7b";

mock.module("next-intl", () => ({
  useTranslations: () => (key: string) => {
    const translations: Record<string, string> = {
      exchangeReviewTitle: "How was your exchange?",
      exchangeReviewBlindHint: "Reviews stay hidden until both of you submit.",
      exchangeReviewRating: "Your rating",
      exchangeReviewFeedback: "Comments (optional)",
      exchangeReviewFeedbackPlaceholder: "Share a few words",
      exchangeReviewSubmit: "Submit review",
      exchangeReviewSubmitting: "Submitting...",
      exchangeReviewWaiting: "Review submitted — waiting for the other side",
      exchangeReviewRevealed: "Exchange reviews",
      exchangeReviewYou: "You",
      exchangeReviewSubmitError: "Couldn't submit your review",
      rate_your_experience: "Rate your experience",
      rate_count_of_total_stars: "Rate stars",
    };
    return translations[key] || key;
  },
}));

type MockState =
  | { success: true; data: { complete: boolean; items: Record<string, unknown>[]; revealed: boolean } }
  | { success: false; error: { code: string; message: string } };

const actionsState = {
  stateResult: { success: true, data: { complete: false, items: [], revealed: false } } as MockState,
  submitResult: { success: true, data: { id: "review-1" } } as
    | { success: true; data: Record<string, unknown> }
    | { success: false; error: { code: string; message: string } },
};

const getStateMock = mock(() => Promise.resolve(actionsState.stateResult));
const submitMock = mock(() => Promise.resolve(actionsState.submitResult));

mock.module("@/app/actions/chat", () => ({
  getExchangeReviewState: getStateMock,
  submitExchangeReview: submitMock,
}));

import { ExchangeReviewCard } from "@/components/chat/ExchangeReviewCard";

const myRow = {
  id: "review-1",
  roomId: ROOM,
  reviewerId: USER,
  revieweeId: OTHER,
  rating: 5,
  feedback: null,
  createdAt: "2026-12-15T00:00:00Z",
};

const theirRow = {
  id: "review-2",
  roomId: ROOM,
  reviewerId: OTHER,
  revieweeId: USER,
  rating: 4,
  feedback: "Lovely produce!",
  createdAt: "2026-12-15T00:01:00Z",
};

function renderCard(visible = true) {
  return render(
    <ExchangeReviewCard roomId={ROOM} userId={USER} otherParticipantFirstName="Alex" visible={visible} />,
  );
}

describe("ExchangeReviewCard", () => {
  beforeEach(() => {
    getStateMock.mockClear();
    submitMock.mockClear();
    actionsState.stateResult = { success: true, data: { complete: false, items: [], revealed: false } };
    actionsState.submitResult = { success: true, data: { id: "review-1" } };
  });

  it("renders nothing (and fetches nothing) while the exchange is not complete", async () => {
    renderCard();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledWith(ROOM));
    expect(screen.queryByText("How was your exchange?")).toBeNull();
  });

  it("renders nothing when not visible (no fetch at all)", async () => {
    renderCard(false);
    // Give any stray effect a tick to fire.
    await new Promise((r) => setTimeout(r, 0));
    expect(getStateMock).not.toHaveBeenCalled();
    expect(screen.queryByText("How was your exchange?")).toBeNull();
  });

  it("shows the prompt when complete and you haven't submitted", async () => {
    actionsState.stateResult = {
      success: true,
      data: { complete: true, items: [], revealed: false },
    };
    renderCard();
    expect(await screen.findByText("How was your exchange?")).toBeDefined();
    expect(screen.getByText("Reviews stay hidden until both of you submit.")).toBeDefined();
    // Submit is disabled until a rating is picked.
    const submit = screen.getByRole("button", { name: "Submit review" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
  });

  it("submitting refetches and lands on the waiting state", async () => {
    actionsState.stateResult = {
      success: true,
      data: { complete: true, items: [], revealed: false },
    };
    // After submit, the refetch returns my row (blind: only mine is visible).
    submitMock.mockImplementation(() => {
      actionsState.stateResult = {
        success: true,
        data: { complete: true, items: [myRow], revealed: false },
      };
      return Promise.resolve({ success: true, data: { id: "review-1" } });
    });

    renderCard();
    await screen.findByText("How was your exchange?");

    // Pick 5 stars (last star button) then submit.
    const stars = screen.getAllByRole("button", { name: "Rate stars" });
    fireEvent.click(stars[4]);
    fireEvent.click(screen.getByRole("button", { name: "Submit review" }));

    await waitFor(() =>
      expect(screen.getByText("Review submitted — waiting for the other side")).toBeDefined(),
    );
    expect(submitMock).toHaveBeenCalledWith({ roomId: ROOM, rating: 5, feedback: undefined });
  });

  it("a duplicate submit (CONFLICT) refetches into the already-reviewed state", async () => {
    actionsState.stateResult = {
      success: true,
      data: { complete: true, items: [], revealed: false },
    };
    submitMock.mockImplementation(() => {
      actionsState.stateResult = {
        success: true,
        data: { complete: true, items: [myRow], revealed: false },
      };
      return Promise.resolve({
        success: false,
        error: { code: "CONFLICT", message: "You have already reviewed this exchange" },
      });
    });

    renderCard();
    await screen.findByText("How was your exchange?");
    const stars = screen.getAllByRole("button", { name: "Rate stars" });
    fireEvent.click(stars[2]);
    fireEvent.click(screen.getByRole("button", { name: "Submit review" }));

    // CONFLICT must NOT show the error note — the refetch wins.
    await waitFor(() =>
      expect(screen.getByText("Review submitted — waiting for the other side")).toBeDefined(),
    );
    expect(screen.queryByText("Couldn't submit your review")).toBeNull();
  });

  it("shows both reviews, author-labeled, when revealed", async () => {
    actionsState.stateResult = {
      success: true,
      data: { complete: true, items: [myRow, theirRow], revealed: true },
    };
    renderCard();
    expect(await screen.findByText("Exchange reviews")).toBeDefined();
    // Author labels: "You" for mine, the counterpart's name for theirs.
    expect(screen.getAllByText("You").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Alex")).toBeDefined();
    expect(screen.getByText("Lovely produce!")).toBeDefined();
    // No prompt form in the revealed state.
    expect(screen.queryByRole("button", { name: "Submit review" })).toBeNull();
  });

  it("shows an inline error when submit fails with a non-conflict code", async () => {
    actionsState.stateResult = {
      success: true,
      data: { complete: true, items: [], revealed: false },
    };
    submitMock.mockImplementation(() =>
      Promise.resolve({ success: false, error: { code: "NETWORK_ERROR", message: "boom" } }),
    );

    renderCard();
    await screen.findByText("How was your exchange?");
    const stars = screen.getAllByRole("button", { name: "Rate stars" });
    fireEvent.click(stars[3]);
    fireEvent.click(screen.getByRole("button", { name: "Submit review" }));

    expect(await screen.findByText("Couldn't submit your review")).toBeDefined();
    // Still in the prompt state (form remains).
    expect(screen.getByRole("button", { name: "Submit review" })).toBeDefined();
  });
});