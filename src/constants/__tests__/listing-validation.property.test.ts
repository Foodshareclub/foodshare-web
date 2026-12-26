/**
 * Property tests for the shared listing validator (`validateListing`).
 *
 * The validator mirrors the backend rules in
 * `foodshare-backend/supabase/functions/_shared/validation-rules.ts`.
 */

import { describe, it } from "bun:test";
import * as fc from "fast-check";
import { ERROR_MESSAGES, LISTING, validateListing } from "@/constants/validation";
import { assertProperty } from "@/lib/testing/property";

const { title: TITLE, description: DESCRIPTION, quantity: QUANTITY, expiration: EXPIRATION } = LISTING;

/** ASCII-only text: JS `.length` equals the trimmed length, so bounds are exact. */
const asciiText = (minLength: number, maxLength: number) =>
  fc
    .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.".split("")), {
      minLength,
      maxLength,
    })
    .map((chars) => chars.join(""));

/** Arbitrary title of any length, including whitespace and unicode. */
const anyTitle = fc.string({ maxLength: 140 });

const DAY_MS = 24 * 60 * 60 * 1000;

describe("validateListing properties", () => {
  it("isValid is true exactly when there are no errors", async () => {
    await assertProperty(
      fc.property(
        anyTitle,
        fc.string({ maxLength: 600 }),
        fc.integer({ min: -5, max: 1000 }),
        (title, description, quantity) => {
          const result = validateListing(title, description, quantity);
          return result.isValid === (result.errors.length === 0);
        },
      ),
      { name: "validateListing:isValid-iff-no-errors" },
    );
  });

  it("never reports the same error message twice", async () => {
    await assertProperty(
      fc.property(
        anyTitle,
        fc.string({ maxLength: 600 }),
        fc.integer({ min: -5, max: 1000 }),
        (title, description, quantity) => {
          const { errors } = validateListing(title, description, quantity);
          return new Set(errors).size === errors.length;
        },
      ),
      { name: "validateListing:unique-errors" },
    );
  });

  it("rejects a whitespace-only title as empty", async () => {
    await assertProperty(
      fc.property(
        fc
          .array(fc.constantFrom(" ", "\t", "\n", "\r", "\u00a0"), { minLength: 0, maxLength: 20 })
          .map((chars) => chars.join("")),
        fc.string({ maxLength: 600 }),
        fc.integer({ min: 1, max: 1000 }),
        (title, description, quantity) => {
          const result = validateListing(title, description, quantity);
          return !result.isValid && result.errors.includes(ERROR_MESSAGES.titleEmpty);
        },
      ),
      { name: "validateListing:whitespace-title-is-empty" },
    );
  });

  it("accepts a valid title, description and quantity without expiry", async () => {
    const validTitle = asciiText(TITLE.minLength, TITLE.maxLength);
    const validDescription = asciiText(0, DESCRIPTION.maxLength);
    const validQuantity = fc.integer({ min: QUANTITY.min, max: 10_000 });

    await assertProperty(
      fc.property(validTitle, validDescription, validQuantity, (title, description, quantity) => {
        const result = validateListing(title, description, quantity);
        return result.isValid && result.errors.length === 0;
      }),
      { name: "validateListing:valid-input-accepted" },
    );
  });

  it("enforces the title length bounds on the trimmed title", async () => {
    await assertProperty(
      fc.property(anyTitle, (title) => {
        const length = title.trim().length;
        const { errors } = validateListing(title, "", QUANTITY.min);

        if (length === 0) return errors.includes(ERROR_MESSAGES.titleEmpty);
        if (length < TITLE.minLength) return errors.includes(ERROR_MESSAGES.titleTooShort(TITLE.minLength));
        if (length > TITLE.maxLength) return errors.includes(ERROR_MESSAGES.titleTooLong(TITLE.maxLength));
        return !errors.some((error) => error === ERROR_MESSAGES.titleEmpty || error.startsWith("Title "));
      }),
      { name: "validateListing:title-length-bounds" },
    );
  });

  it("enforces the description length bound", async () => {
    const validTitle = asciiText(TITLE.minLength, TITLE.minLength);
    await assertProperty(
      fc.property(fc.string({ maxLength: 700 }), validTitle, (description, title) => {
        const { errors } = validateListing(title, description, QUANTITY.min);
        const tooLong = description.trim().length > DESCRIPTION.maxLength;
        return errors.includes(ERROR_MESSAGES.descriptionTooLong(DESCRIPTION.maxLength)) === tooLong;
      }),
      { name: "validateListing:description-length-bound" },
    );
  });

  it("rejects quantity below the minimum and accepts quantity at or above it", async () => {
    const validTitle = asciiText(TITLE.minLength, TITLE.minLength);
    await assertProperty(
      fc.property(fc.integer({ min: -10_000, max: 10_000 }), validTitle, (quantity, title) => {
        const { errors } = validateListing(title, "", quantity);
        const tooSmall = quantity < QUANTITY.min;
        return errors.includes(ERROR_MESSAGES.invalidQuantity) === tooSmall;
      }),
      { name: "validateListing:quantity-bound" },
    );
  });

  it("rejects expiration dates in the past and beyond the horizon", async () => {
    const validTitle = asciiText(TITLE.minLength, TITLE.minLength);
    const now = Date.now();

    await assertProperty(
      fc.property(
        fc.integer({ min: 1, max: 24 * 60 }).map((minutes) => new Date(now - minutes * 60 * 1000)),
        validTitle,
        (expiresAt, title) => {
          const { errors } = validateListing(title, "", QUANTITY.min, expiresAt);
          return errors.includes(ERROR_MESSAGES.expirationInPast);
        },
      ),
      { name: "validateListing:expiration-in-past" },
    );

    await assertProperty(
      fc.property(
        fc.integer({ min: EXPIRATION.maxDays + 2, max: 3650 }).map((days) => new Date(now + days * DAY_MS)),
        validTitle,
        (expiresAt, title) => {
          const { errors } = validateListing(title, "", QUANTITY.min, expiresAt);
          return errors.includes(ERROR_MESSAGES.expirationTooFarFuture(EXPIRATION.maxDays));
        },
      ),
      { name: "validateListing:expiration-too-far" },
    );

    await assertProperty(
      fc.property(
        fc.integer({ min: 1, max: EXPIRATION.maxDays - 1 }).map((days) => new Date(now + days * DAY_MS)),
        validTitle,
        (expiresAt, title) => {
          const result = validateListing(title, "", QUANTITY.min, expiresAt);
          return result.isValid;
        },
      ),
      { name: "validateListing:expiration-within-horizon" },
    );
  });
});
