/** Evaluates LightGBM trees exported by stockout/export.py. */

export interface Tree {
  /** split feature, threshold (a list for categorical splits), missing rule, children, leaf values */
  f: number[];
  t: (number | number[])[];
  m: number[];
  l: number[];
  r: number[];
  v: number[];
}

export interface PortableModel {
  features: string[];
  mean: Tree[];
  low: Tree[];
  high: Tree[];
}

export function evaluate(trees: Tree[], row: number[]): number {
  let total = 0;
  for (const tree of trees) {
    let node = tree.f.length ? 0 : -1;
    while (node >= 0) {
      const x = row[tree.f[node]!]!;
      const cut = tree.t[node]!;
      const missing = tree.m[node]!;
      const left = Array.isArray(cut)
        ? !Number.isNaN(x) && cut.includes(Math.trunc(x))
        : Number.isNaN(x)
          ? missing === 2 || (missing === 0 && 0 <= cut)
          : x <= cut;
      node = left ? tree.l[node]! : tree.r[node]!;
    }
    total += tree.v[-node - 1]!;
  }
  return total;
}
