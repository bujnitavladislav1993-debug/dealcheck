// True only for a complete California ZIP (90001–96162). Anything missing,
// malformed or out of state returns false, so callers fail safe: when we don't
// know where a lead lives, they are treated as NOT in California.
export function isCaliforniaZip(zip) {
  const z = String(zip == null ? '' : zip).trim();
  if (!/^\d{5}(-\d{4})?$/.test(z)) return false;
  const n = parseInt(z.slice(0, 5), 10);
  return n >= 90001 && n <= 96162;
}
