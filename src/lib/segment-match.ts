/** Igual ao segmentKey do backend (crm-company-import.js): ignora acento, caixa, pontuação e plural em "s". */
export function segmentKey(name: string) {
  return name
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/&/g, " e ")
    .replace(/[^a-z0-9]+/g, " ").trim()
    .split(" ").map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)).join(" ");
}

function editDistance(a: string, b: string) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

/** 0 a 1. Um nome contido no outro ("Varejo" e "Varejo de moda") também conta como parecido. */
function similarity(a: string, b: string) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 4 && ` ${long} `.includes(` ${short} `)) return 0.8;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}

export interface SegmentMatch {
  id: string;
  exact: boolean;
}

/** Segmento cadastrado igual ou parecido com o nome da planilha, ou null. */
export function findSegment(name: string, segments: Array<{ id: string; name: string }>): SegmentMatch | null {
  const key = segmentKey(name);
  const exact = segments.find((s) => segmentKey(s.name) === key);
  if (exact) return { id: exact.id, exact: true };
  const best = segments
    .map((s) => ({ id: s.id, score: similarity(key, segmentKey(s.name)) }))
    .sort((a, b) => b.score - a.score)[0];
  return best && best.score >= 0.75 ? { id: best.id, exact: false } : null;
}
