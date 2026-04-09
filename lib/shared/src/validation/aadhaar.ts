const VERHOEFF_D: number[][] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];

const VERHOEFF_P: number[][] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export function verhoeffValidate(num: string): boolean {
  if (!/^\d+$/.test(num)) return false;
  let c = 0;
  const digits = num.split("").reverse().map(Number);
  for (let i = 0; i < digits.length; i++) {
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][digits[i]]];
  }
  return c === 0;
}

export function validateAadhaar(aadhaar: string): { valid: boolean; error?: string } {
  const cleaned = aadhaar.replace(/\s/g, "");
  if (cleaned.length === 0) {
    return { valid: true };
  }
  if (!/^\d{12}$/.test(cleaned)) {
    return { valid: false, error: "Aadhaar number must be exactly 12 digits" };
  }
  if (/^0/.test(cleaned)) {
    return { valid: false, error: "Aadhaar number cannot start with 0" };
  }
  if (/^1/.test(cleaned)) {
    return { valid: false, error: "Aadhaar number cannot start with 1" };
  }
  if (!verhoeffValidate(cleaned)) {
    return { valid: false, error: "Invalid Aadhaar number (checksum failed)" };
  }
  return { valid: true };
}

export function validateAbhaId(abhaId: string): { valid: boolean; error?: string } {
  if (!abhaId || abhaId.trim().length === 0) {
    return { valid: true };
  }
  const trimmed = abhaId.trim();
  const numeric14 = /^\d{14}$/;
  const formatted = /^\d{2}-\d{4}-\d{4}-\d{4}$/;
  if (numeric14.test(trimmed) || formatted.test(trimmed)) {
    return { valid: true };
  }
  return { valid: false, error: "ABHA ID must be 14 digits (e.g., 12345678901234 or 12-3456-7890-1234)" };
}
