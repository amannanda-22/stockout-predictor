/** Gamma distribution functions, accurate to about 1e-12 relative error. */

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

export function logGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const z = x - 1;
  let sum = LANCZOS[0]!;
  for (let i = 1; i < 9; i++) sum += LANCZOS[i]! / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(sum);
}

/** Upper regularised incomplete gamma Q(a, x) = P(X > x) for X ~ Gamma(a, 1). */
export function upperGamma(a: number, x: number): number {
  if (x <= 0) return 1;
  const front = Math.exp(-x + a * Math.log(x) - logGamma(a));
  if (x < a + 1) {
    let term = 1 / a;
    let sum = term;
    for (let n = 1; n < 10_000; n++) {
      term *= x / (a + n);
      sum += term;
      if (term < sum * 1e-16) break;
    }
    return Math.max(1 - sum * front, 0);
  }
  // Lentz's continued fraction.
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 10_000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const step = d * c;
    h *= step;
    if (Math.abs(step - 1) < 1e-15) break;
  }
  return front * h;
}

/** x such that P(X <= x) = p for X ~ Gamma(shape, scale). */
export function gammaQuantile(p: number, shape: number, scale: number): number {
  if (p <= 0) return 0;
  const tail = 1 - p;
  let low = 0;
  let high = Math.max(shape, 1);
  while (upperGamma(shape, high) > tail) high *= 2;
  let x = Math.min(shape, high / 2);
  const norm = logGamma(shape);
  // Newton steps, kept inside a bracket that always contains the root.
  for (let i = 0; i < 200; i++) {
    const gap = upperGamma(shape, x) - tail;
    if (gap > 0) low = x;
    else high = x;
    const density = Math.exp((shape - 1) * Math.log(x) - x - norm);
    let next = x + gap / density;
    if (!(next > low && next < high)) next = (low + high) / 2;
    if (Math.abs(next - x) <= 1e-14 * Math.max(next, 1e-300)) return next * scale;
    x = next;
  }
  return x * scale;
}
