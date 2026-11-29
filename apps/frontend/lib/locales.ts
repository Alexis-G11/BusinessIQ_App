/** Phone and password helpers shared by the sign-up, profile and security screens. */

export function normalizePhone(value: string): string {
  return value.replace(/[\s().-]/g, '');
}

/** International format: "+" then country code and number, 8–15 digits in total. */
export function isValidPhone(value: string): boolean {
  return /^\+[1-9]\d{7,14}$/.test(normalizePhone(value));
}

/** Password rules shared with the API (app/schemas/auth.py). */
export function passwordChecks(password: string) {
  return [
    { label: 'At least 10 characters', ok: password.length >= 10 },
    { label: 'Upper-case and lower-case letters', ok: /[a-z]/.test(password) && /[A-Z]/.test(password) },
    { label: 'At least one number', ok: /\d/.test(password) },
  ];
}
