import { badRequest } from './errors.js';

/**
 * Parse a decimal number or string into an exact scaled integer (BigInt)
 * to avoid IEEE-754 floating-point drift in money (scale 2) and quantities (scale 3).
 */
export function toScaledInt(value, scale) {
  const str = typeof value === 'number' ? value.toString() : String(value ?? '').trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    throw badRequest(`Invalid numeric value: ${str}`);
  }
  const negative = str.startsWith('-');
  const unsigned = negative ? str.slice(1) : str;
  const [whole, frac = ''] = unsigned.split('.');
  if (frac.length > scale) {
    throw badRequest(`Value ${str} exceeds maximum ${scale} decimal places`);
  }
  const paddedFrac = frac.padEnd(scale, '0');
  const scaled = BigInt(`${whole}${paddedFrac}`);
  return negative ? -scaled : scaled;
}

export function fromScaledInt(scaled, scale) {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const factor = 10n ** BigInt(scale);
  const whole = abs / factor;
  const frac = (abs % factor).toString().padStart(scale, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/**
 * Compute money line total = round(qty (scale 3) * unitMoney (scale 2) / 1000) in scale 2.
 */
export function multiplyQtyByMoney(qtyScaled3, moneyScaled2) {
  const product = qtyScaled3 * moneyScaled2; // scale 5
  const sign = product < 0n ? -1n : 1n;
  const abs = product < 0n ? -product : product;
  // Half-up rounding from scale 5 to scale 2 (divide by 1000)
  const rounded = (abs + 500n) / 1000n;
  return sign * rounded;
}

export function hasFractionalPart(qtyScaled3) {
  return qtyScaled3 % 1000n !== 0n;
}

export function formatMoney(decimalVal) {
  return fromScaledInt(toScaledInt(decimalVal.toString(), 2), 2);
}

export function formatQty(decimalVal) {
  return fromScaledInt(toScaledInt(decimalVal.toString(), 3), 3);
}
