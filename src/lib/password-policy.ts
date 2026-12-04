/**
 * Central password policy.
 *
 * Every place that creates or changes a password must use this file so the
 * rule is always the same: a "mixed character" password with uppercase,
 * lowercase, number and special character.
 */

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 100;

export const PASSWORD_POLICY_HINT =
  "Password must be at least 8 characters and contain an uppercase letter, a lowercase letter, a number and a special character.";

export interface PasswordChecks {
  minLength: boolean;
  maxLength: boolean;
  uppercase: boolean;
  lowercase: boolean;
  number: boolean;
  special: boolean;
}

export interface PasswordEvaluation {
  valid: boolean;
  checks: PasswordChecks;
}

/**
 * Returns which rules a password currently passes.
 * Used by the UI checklist.
 */
export function evaluatePassword(password: string): PasswordEvaluation {
  const checks: PasswordChecks = {
    minLength: password.length >= PASSWORD_MIN_LENGTH,
    maxLength: password.length <= PASSWORD_MAX_LENGTH,
    uppercase: /[A-Z]/.test(password),
    lowercase: /[a-z]/.test(password),
    number: /\d/.test(password),
    special: /[^A-Za-z0-9\s]/.test(password),
  };

  return {
    valid: Object.values(checks).every(Boolean),
    checks,
  };
}

/**
 * Returns the first policy error, or null when the password is valid.
 * Used by API routes and server-side validation.
 */
export function getPasswordPolicyError(password: unknown): string | null {
  if (typeof password !== "string" || password.trim().length === 0) {
    return "Password is required.";
  }

  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`;
  }

  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} characters long.`;
  }

  if (!/[A-Z]/.test(password)) {
    return "Password must contain at least one uppercase letter (A-Z).";
  }

  if (!/[a-z]/.test(password)) {
    return "Password must contain at least one lowercase letter (a-z).";
  }

  if (!/\d/.test(password)) {
    return "Password must contain at least one number (0-9).";
  }

  if (!/[^A-Za-z0-9\s]/.test(password)) {
    return "Password must contain at least one special character (!@#$%^&*).";
  }

  return null;
}
