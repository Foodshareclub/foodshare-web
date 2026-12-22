/**
 * Listing Validator Property Tests
 * Property-based tests for validateListing (src/constants/validation.ts).
 *
 * The zod schemas in the server actions (e.g. createProductSchema in
 * src/app/actions/products.ts) are module-private inside 'use server' files,
 * so the property-testable listing-validation surface on web is the pure
 * validator that mirrors the backend validation rules — this file.
 *
 * Properties:
 *  1. Valid shapes are accepted (title/description/quantity/expiration).
 *  2. Invalid shapes are rejected with the matching error message.
 *  3. Boundary lengths are accepted exactly at the limit, rejected past it.
 *  4. Invariant: isValid === (errors.length === 0) for every input.
 *
 * Shrunk counterexamples found by these properties are stored under
 * src/__tests__/fixtures/counterexamples/ and replayed by
 * counterexamples.replay.test.ts (see that file's header for the workflow).
 */

import { describe, expect, it } from "bun:test";

import * as fc from "fast-check";
import { ERROR_MESSAGES, LISTING, validateListing } from "@/constants/validation";

// Non-whitespace alphabet so generated strings survive the validator's trim()
// at a predictable length (a whitespace-only title is a separate, explicit case).
const titleAlphabet = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789");
const descriptionAlphabet = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789 .,;:");

const titleArbitrary = (minLength: number, maxLength: number) =>
  fc.string({ unit: titleAlphabet, minLength, maxLength });

const descriptionArbitrary = (minLength: number, maxLength: number) =>
  fc.string({ unit: descriptionAlphabet, minLength, maxLength });

// Expiration offsets stay at least a day inside/outside the 30-day window:
// validateListing computes its window from its own `new Date()` call, so a
// sample exactly at the 30-day boundary would be flaky by milliseconds.
// Deterministic offsets keep every failing sample reproducible.
const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000);

describe("validateListing properties", () => {
  /**
   * Property 1: any title of length [minLength, maxLength], any description of
   * length [0, maxLength], quantity >= 1, and no (or near-future) expiration
   * is accepted with zero errors.
   */
  it("Property 1: valid shapes are accepted", () => {
    fc.assert(
      fc.property(
        titleArbitrary(LISTING.title.minLength, LISTING.title.maxLength),
        descriptionArbitrary(0, LISTING.description.maxLength),
        fc.integer({ min: LISTING.quantity.min, max: 10_000 }),
        fc.option(fc.integer({ min: 1, max: 29 }), { nil: undefined }),
        (title, description, quantity, expiryDays) => {
          const expiresAt = expiryDays === undefined ? undefined : daysFromNow(expiryDays);
          const result = validateListing(title, description, quantity, expiresAt);
          expect(result.isValid).toBe(true);
          expect(result.errors).toEqual([]);
        },
      ),
      { numRuns: 200 },
    );
  });

  /**
   * Property 2: each violation class is rejected with its specific message —
   * short title, long title, whitespace-only title, long description,
   * quantity < 1, past expiration, expiration beyond the max window.
   */
  it("Property 2: invalid shapes are rejected with the matching error", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          // short title (1..minLength-1 chars)
          titleArbitrary(1, LISTING.title.minLength - 1).map((title) => ({
            title,
            description: "",
            quantity: 1,
            expiresAt: undefined,
            expected: [ERROR_MESSAGES.titleTooShort(LISTING.title.minLength)],
          })),
          // long title
          titleArbitrary(LISTING.title.maxLength + 1, LISTING.title.maxLength + 50).map((title) => ({
            title,
            description: "",
            quantity: 1,
            expiresAt: undefined,
            expected: [ERROR_MESSAGES.titleTooLong(LISTING.title.maxLength)],
          })),
          // whitespace-only title
          fc
            .string({
              unit: fc.constantFrom(" ", "\t", "\n"),
              minLength: 1,
              maxLength: 10,
            })
            .map((title) => ({
              title,
              description: "",
              quantity: 1,
              expiresAt: undefined,
              expected: [ERROR_MESSAGES.titleEmpty],
            })),
          // long description
          descriptionArbitrary(LISTING.description.maxLength + 1, LISTING.description.maxLength + 100).map(
            (description) => ({
              title: "valid title",
              description,
              quantity: 1,
              expiresAt: undefined,
              expected: [ERROR_MESSAGES.descriptionTooLong(LISTING.description.maxLength)],
            }),
          ),
          // quantity below the minimum
          fc.integer({ min: -1_000, max: LISTING.quantity.min - 1 }).map((quantity) => ({
            title: "valid title",
            description: "",
            quantity,
            expiresAt: undefined,
            expected: [ERROR_MESSAGES.invalidQuantity],
          })),
          // expiration in the past
          fc.integer({ min: 1, max: 30 }).map((days) => ({
            title: "valid title",
            description: "",
            quantity: 1,
            expiresAt: daysFromNow(-days),
            expected: [ERROR_MESSAGES.expirationInPast],
          })),
          // expiration beyond the max window
          fc
            .integer({
              min: LISTING.expiration.maxDays + 1,
              max: LISTING.expiration.maxDays + 30,
            })
            .map((days) => ({
              title: "valid title",
              description: "",
              quantity: 1,
              expiresAt: daysFromNow(days),
              expected: [ERROR_MESSAGES.expirationTooFarFuture(LISTING.expiration.maxDays)],
            })),
        ),
        (sample) => {
          const result = validateListing(sample.title, sample.description, sample.quantity, sample.expiresAt);
          expect(result.isValid).toBe(false);
          expect(result.errors).toEqual(sample.expected);
        },
      ),
      { numRuns: 200 },
    );
  });

  /**
   * Property 3: exact string-length boundaries — a title of exactly
   * minLength/maxLength is valid, one char under/over is invalid; likewise a
   * description of exactly maxLength is valid and maxLength+1 invalid.
   */
  it("Property 3: boundary lengths are accepted exactly at the limit", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(LISTING.title.minLength, LISTING.title.maxLength),
        fc.constantFrom(LISTING.description.maxLength),
        (titleLength, descriptionLength) => {
          const title = "a".repeat(titleLength);
          const description = "b".repeat(descriptionLength);
          const result = validateListing(title, description, LISTING.quantity.min);
          expect(result.isValid).toBe(true);
          expect(result.errors).toEqual([]);
        },
      ),
      { numRuns: 20 },
    );

    fc.assert(
      fc.property(
        fc.constantFrom(LISTING.title.minLength - 1, LISTING.title.maxLength + 1),
        fc.constantFrom(LISTING.description.maxLength + 1),
        (titleLength, descriptionLength) => {
          const result = validateListing("a".repeat(titleLength), "b".repeat(descriptionLength), 1);
          expect(result.isValid).toBe(false);
        },
      ),
      { numRuns: 20 },
    );
  });

  /**
   * Property 4: the result is self-consistent — isValid is true exactly when
   * the error list is empty, for arbitrary (including nonsensical) inputs.
   */
  it("Property 4: isValid === (errors.length === 0) invariant", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 120 }),
        fc.string({ minLength: 0, maxLength: 600 }),
        fc.double({ min: -10, max: 10, noNaN: true, noDefaultInfinity: true }),
        fc.option(fc.integer({ min: -400, max: 400 }), { nil: undefined }),
        (title, description, quantity, expiryDays) => {
          const expiresAt = expiryDays === undefined ? undefined : daysFromNow(expiryDays);
          const result = validateListing(title, description, quantity, expiresAt);
          expect(result.isValid).toBe(result.errors.length === 0);
        },
      ),
      { numRuns: 200 },
    );
  });
});
