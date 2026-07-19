'use strict';

/** Base class for expected, client-facing errors (mapped to 4xx by the API). */
class DomainError extends Error {
  constructor(message, code, httpStatus = 400) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

class NotFoundError extends DomainError {
  constructor(message) {
    super(message, 'NOT_FOUND', 404);
  }
}

class ValidationError extends DomainError {
  constructor(message) {
    super(message, 'VALIDATION', 400);
  }
}

/** e.g. reconciling an already-terminal sale, or an illegal withdrawal transition. */
class ConflictError extends DomainError {
  constructor(message, code = 'CONFLICT') {
    super(message, code, 409);
  }
}

/** Withdrawal blocked by the 24h cooldown. */
class CooldownError extends DomainError {
  constructor(message, retryAfterMs) {
    super(message, 'WITHDRAWAL_COOLDOWN', 429);
    this.retryAfterMs = retryAfterMs;
  }
}

/** Withdrawal amount exceeds withdrawable balance. */
class InsufficientBalanceError extends DomainError {
  constructor(message) {
    super(message, 'INSUFFICIENT_BALANCE', 422);
  }
}

module.exports = {
  DomainError,
  NotFoundError,
  ValidationError,
  ConflictError,
  CooldownError,
  InsufficientBalanceError,
};
