/** Phone and password helpers shared by the sign-up, profile and security screens. */

export function normalizePhone(value: string): string {
  return value.replace(/[\s().-]/g, '');
}

/** International format: "+" then country code and number, 8–15 digits in total. */
export function isValidPhone(value: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(normalizePhone(value));
}

/** Password rules shared with the API (app/schemas/auth.py). */
// The same list the server refuses, so people learn before they press Create account.
const COMMON_PASSWORDS = new Set(['password1', 'password12', 'password123', 'qwerty1234', 'qwertyuiop1', '1234567890a',
  'welcome123', 'letmein123', 'admin12345', 'business123', 'iloveyou123']);

export function passwordChecks(password: string) {
  return [
    { label: 'At least 10 characters', ok: password.length >= 10 },
    { label: 'Upper-case and lower-case letters', ok: /[a-z]/.test(password) && /[A-Z]/.test(password) },
    { label: 'At least one number', ok: /\d/.test(password) },
    { label: 'Not a common password (like Password123)', ok: password.length > 0 && !COMMON_PASSWORDS.has(password.toLowerCase()) },
  ];
}
