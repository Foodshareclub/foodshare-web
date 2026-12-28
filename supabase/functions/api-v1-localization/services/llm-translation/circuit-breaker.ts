/**
 * Per-service circuit breakers with half-open state, plus service
 * last-success/last-error tracking (extracted from llm-translation.ts).
 */

import type { CircuitBreakerState } from "./types.ts";

import type { StructuredLogger } from "./structured-logger.ts";

const INITIAL_SERVICES = ["llm", "deepl", "google", "microsoft", "amazon"];

export class CircuitBreakerPool {
  readonly circuitBreakers: Map<string, CircuitBreakerState> = new Map();

  readonly serviceLastSuccess: Map<string, number> = new Map();

  readonly serviceLastError: Map<string, string> = new Map();

  private readonly CIRCUIT_CONFIG = {
    failureThreshold: 3,

    successThreshold: 2, // Successes needed in half-open to close

    resetTimeout: 60000, // 1 minute

    halfOpenRequests: 2,
  };

  constructor() {
    // Initialize circuit breakers for all services

    for (const service of INITIAL_SERVICES) {
      this.circuitBreakers.set(service, {
        failures: 0,

        successes: 0,

        lastFailure: 0,

        lastSuccess: 0,

        state: "CLOSED",

        openUntil: 0,
      });
    }
  }

  /**
   * Get circuit breaker state for a service
   */
  getCircuitBreaker(service: string): CircuitBreakerState {
    let cb = this.circuitBreakers.get(service);
    if (!cb) {
      cb = {
        failures: 0,
        successes: 0,
        lastFailure: 0,
        lastSuccess: 0,
        state: "CLOSED",
        openUntil: 0,
      };
      this.circuitBreakers.set(service, cb);
    }
    return cb;
  }

  /**
   * Check if circuit allows request for a service
   */
  isCircuitAllowed(service: string, logger: StructuredLogger): boolean {
    const cb = this.getCircuitBreaker(service);
    const now = Date.now();

    switch (cb.state) {
      case "CLOSED":
        return true;

      case "OPEN":
        if (now >= cb.openUntil) {
          // Transition to half-open
          cb.state = "HALF_OPEN";
          cb.successes = 0;
          logger.info("circuit_half_open", { service });
          return true;
        }
        logger.debug("circuit_open_blocked", {
          service,
          openUntil: new Date(cb.openUntil).toISOString(),
        });
        return false;

      case "HALF_OPEN":
        // Allow limited requests in half-open state
        return cb.successes < this.CIRCUIT_CONFIG.halfOpenRequests;
    }
  }

  /**
   * Record success for circuit breaker
   */
  recordCircuitSuccess(service: string, logger: StructuredLogger): void {
    const cb = this.getCircuitBreaker(service);
    cb.lastSuccess = Date.now();
    cb.failures = 0;
    this.serviceLastSuccess.set(service, Date.now());

    if (cb.state === "HALF_OPEN") {
      cb.successes++;
      if (cb.successes >= this.CIRCUIT_CONFIG.successThreshold) {
        cb.state = "CLOSED";
        logger.info("circuit_closed", {
          service,
          reason: "success_threshold_reached",
        });
      }
    }
  }

  /**
   * Record failure for circuit breaker
   */
  recordCircuitFailure(service: string, error: string, logger: StructuredLogger): void {
    const cb = this.getCircuitBreaker(service);
    cb.failures++;
    cb.lastFailure = Date.now();
    this.serviceLastError.set(service, error);

    if (cb.state === "HALF_OPEN") {
      // Immediately re-open on failure in half-open
      cb.state = "OPEN";
      cb.openUntil = Date.now() + this.CIRCUIT_CONFIG.resetTimeout;
      logger.warn("circuit_reopened", { service, error });
    } else if (cb.failures >= this.CIRCUIT_CONFIG.failureThreshold) {
      cb.state = "OPEN";
      cb.openUntil = Date.now() + this.CIRCUIT_CONFIG.resetTimeout;
      logger.error("circuit_opened", {
        service,
        failures: cb.failures,
        openUntil: new Date(cb.openUntil).toISOString(),
      });
    }
  }
}
