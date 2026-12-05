// Numbers exactly as the engine of record (Python) computes and prints them, so a tool's text and every threshold
// match it to the last digit. Python's statistics.fmean is a correctly rounded sum divided by n; statistics.pstdev
// is exact arithmetic with a correctly rounded square root; its format() rounds the exact binary value half to even.
// All three are reproduced here with BigInt.

const VIEW = new DataView(new ArrayBuffer(8));

/** A finite double as an exact fraction: value = n / 2^k, with k >= 0. */
function exact(x) {
  if (x === 0) return { n: 0n, k: 0 };
  VIEW.setFloat64(0, x);
  const hi = VIEW.getUint32(0);
  const biased = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(VIEW.getUint32(4));
  let e = biased === 0 ? -1074 : biased - 1075;
  if (biased !== 0) mant |= 1n << 52n;
  while (e < 0 && (mant & 1n) === 0n) {
    mant >>= 1n;
    e += 1;
  }
  const n = hi >>> 31 ? -mant : mant;
  return e >= 0 ? { n: n << BigInt(e), k: 0 } : { n, k: -e };
}

const bitLength = (n) => (n === 0n ? 0 : n.toString(2).length);
const KEPT_BITS = 64; // more than 53 + 2, so rounding the kept bits (with a sticky bit) rounds the whole correctly

/** n / 2^k as the nearest double (ties to even). */
function toDouble(n, k) {
  const negative = n < 0n;
  let m = negative ? -n : n;
  let exponent = -k;
  const extra = bitLength(m) - KEPT_BITS;
  if (extra > 0) {
    const dropped = m & ((1n << BigInt(extra)) - 1n);
    m = (m >> BigInt(extra)) | (dropped ? 1n : 0n);
    exponent += extra;
  }
  let value = Number(m); // BigInt to Number rounds to nearest, ties to even
  for (let left = exponent; left !== 0; left -= Math.sign(left) * Math.min(Math.abs(left), 1000)) {
    value *= 2 ** (Math.sign(left) * Math.min(Math.abs(left), 1000));
  }
  return negative ? -value : value; // ponytail: exact unless the result is subnormal, which no reading is
}

function exactSum(values) {
  const parts = values.map(exact);
  const k = Math.max(0, ...parts.map((p) => p.k));
  return { n: parts.reduce((sum, p) => sum + (p.n << BigInt(k - p.k)), 0n), k };
}

/** math.fsum: the correctly rounded sum. */
export function fsum(values) {
  const { n, k } = exactSum(values);
  return toDouble(n, k);
}

/** statistics.fmean. */
export function fmean(values) {
  return fsum(values) / values.length;
}

function isqrt(n) {
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(bitLength(n) / 2));
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/** The square root of n/m rounded to an integer, round-to-odd (Python's statistics._integer_sqrt_of_frac_rto). */
function sqrtRto(n, m) {
  const a = isqrt(n / m);
  return a * a * m !== n ? a | 1n : a;
}

const SQRT_BIT_WIDTH = 2 * 53 + 3;

/** The correctly rounded square root of n/m (Python's statistics._float_sqrt_of_frac). */
function sqrtOfFrac(n, m) {
  const q = Math.floor((bitLength(n) - bitLength(m) - SQRT_BIT_WIDTH) / 2);
  if (q >= 0) return Number(sqrtRto(n, m << BigInt(2 * q)) << BigInt(q));
  return Number(sqrtRto(n << BigInt(-2 * q), m)) / 2 ** -q;
}

/** statistics.pstdev: exact sums of x and x², then a correctly rounded square root.
    @param {number[]} values */
export function pstdev(values) {
  const count = BigInt(values.length);
  const parts = values.map(exact);
  const k = Math.max(0, ...parts.map((p) => p.k));
  const sx = parts.reduce((sum, p) => sum + (p.n << BigInt(k - p.k)), 0n); // over 2^k
  const sxx = parts.reduce((sum, p) => sum + ((p.n * p.n) << BigInt(2 * (k - p.k))), 0n); // over 2^2k
  const numerator = count * sxx - sx * sx; // variance = numerator / (count² · 2^2k)
  if (numerator === 0n) return 0;
  return sqrtOfFrac(numerator, count * count << BigInt(2 * k));
}

// --- format() ------------------------------------------------------------------------------------------------

/** |x| as an exact decimal: value = digits / 10^scale, digits a BigInt; and whether x is negative (or -0). */
function decimal(x) {
  const { n, k } = exact(x);
  const negative = x < 0 || Object.is(x, -0);
  const magnitude = n < 0n ? -n : n;
  return { negative, digits: magnitude * 5n ** BigInt(k), scale: k };
}

/** digits / 10^scale rounded half to even to `places` decimals (negative: tens, hundreds...), as an integer count
    of 10^-places. */
function roundHalfEven(digits, scale, places) {
  if (places >= scale) return digits * 10n ** BigInt(places - scale);
  const unit = 10n ** BigInt(scale - places);
  const q = digits / unit;
  const twice = 2n * (digits % unit);
  return twice > unit || (twice === unit && q % 2n === 1n) ? q + 1n : q;
}

function withPoint(units, places) {
  if (places <= 0) return (units * 10n ** BigInt(-places)).toString();
  const s = units.toString().padStart(places + 1, '0');
  return `${s.slice(0, -places)}.${s.slice(-places)}`;
}

/** format(x, '.{places}f'), or with sign '+' format(x, '+.{places}f'). */
export function fixed(x, places, sign = '') {
  const { negative, digits, scale } = decimal(x);
  return (negative ? '-' : sign) + withPoint(roundHalfEven(digits, scale, places), places);
}

/** format(x, '.{precision}g'); format(x, 'g') is precision 6. */
export function general(x, precision = 6) {
  const p = Math.max(precision, 1);
  const { negative, digits, scale } = decimal(x);
  const sign = negative ? '-' : '';
  if (digits === 0n) return `${sign}0`;
  let exponent = digits.toString().length - 1 - scale;
  let units = roundHalfEven(digits, scale, p - 1 - exponent);
  if (units.toString().length > p) { // rounding carried into a new digit, e.g. 9.9996 to 10.00
    exponent += 1;
    units /= 10n;
  }
  const trim = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
  if (exponent >= -4 && exponent < p) return sign + trim(withPoint(units, p - 1 - exponent));
  const mantissa = trim(withPoint(units, p - 1));
  return `${sign}${mantissa}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
}

/** format(x, '.0%'). */
export function percent(x) {
  return `${fixed(x * 100, 0)}%`;
}

/** format(n, '+d') for an integer. */
export function signedInt(n) {
  return `${n < 0 ? '-' : '+'}${Math.abs(n)}`;
}

// --- str() and repr() of what a model can send as a tool argument -----------------------------------------------

/** repr() of a JSON value as Python prints it. */
export function pyRepr(value) {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(', ')}]`;
  if (typeof value === 'object') return `{${Object.entries(value).map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`).join(', ')}}`;
  const s = String(value);
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  const body = [...s].map((ch) => {
    if (ch === '\\') return '\\\\';
    if (ch === quote) return `\\${quote}`;
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    if (ch === '\t') return '\\t';
    const code = ch.codePointAt(0);
    return code < 0x20 || code === 0x7f ? `\\x${code.toString(16).padStart(2, '0')}` : ch;
  }).join('');
  return quote + body + quote;
}

/** str() of a JSON value as Python prints it. */
export function pyStr(value) {
  return typeof value === 'string' ? value : pyRepr(value);
}

/** str.strip(chars). */
export function strip(s, chars) {
  let start = 0;
  let end = s.length;
  while (start < end && chars.includes(s[start])) start += 1;
  while (end > start && chars.includes(s[end - 1])) end -= 1;
  return s.slice(start, end);
}
