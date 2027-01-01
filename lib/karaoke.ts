// Surlignage « karaoké » : pendant l'écoute, le mot prononcé est surligné dans le texte.
// Google ne donne pas l'heure de chaque mot, seulement le texte de chaque extrait de 2 minutes.
// L'heure de chaque mot est donc ESTIMÉE, sans IA et sans coût :
// 1. dans l'audio de l'extrait, on repère les moments de parole et les silences (énergie du son) ;
// 2. les mots de l'extrait sont répartis sur les seuls moments de parole, chacun selon sa longueur
//    (nombre de lettres, harakat non comptées). Les pauses ne font donc pas dériver le surlignage.

export type Speech = {
  duration: number; // durée de l'extrait (secondes)
  intervals: [number, number][]; // moments de parole (début, fin), en secondes
};

const FRAME_SECONDS = 0.02; // analyse par tranches de 20 ms
const MIN_PAUSE = 0.15; // un silence plus court reste dans la parole (entre deux syllabes)
const MIN_SPEECH = 0.06; // un bruit plus court n'est pas de la parole

// Échantillons d'un fichier WAV 16 bits mono (ceux fabriqués par lib/audio.ts).
export function wavSamples(buffer: ArrayBuffer): {
  samples: Int16Array;
  sampleRate: number;
} {
  const view = new DataView(buffer);
  const sampleRate = view.getUint32(24, true);
  // Recherche du bloc « data » (en général juste après l'en-tête de 44 octets).
  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
    const size = view.getUint32(offset + 4, true);
    if (id === "data") {
      const length = Math.min(size, buffer.byteLength - offset - 8) >> 1;
      return {
        samples: new Int16Array(
          buffer.slice(offset + 8, offset + 8 + length * 2),
        ),
        sampleRate,
      };
    }
    offset += 8 + size + (size % 2);
  }
  return { samples: new Int16Array(0), sampleRate };
}

// Repère les moments de parole : seuil placé entre le niveau du bruit de fond et celui de la voix,
// mesurés sur l'extrait lui-même (s'adapte à chaque enregistrement).
export function findSpeech(
  samples: ArrayLike<number>,
  sampleRate: number,
): Speech {
  const duration = samples.length / sampleRate;
  const frame = Math.max(1, Math.round(FRAME_SECONDS * sampleRate));
  const levels: number[] = [];
  for (let start = 0; start < samples.length; start += frame) {
    const end = Math.min(samples.length, start + frame);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] * samples[i];
    levels.push(10 * Math.log10(sum / (end - start) + 1e-9));
  }
  if (levels.length === 0) return { duration, intervals: [] };
  const sorted = [...levels].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const voice = sorted[Math.floor(sorted.length * 0.9)];
  // Enregistrement sans vrai silence (musique, bruit constant) : tout compte comme parole.
  if (voice - floor < 6) return { duration, intervals: [[0, duration]] };
  const threshold = floor + (voice - floor) * 0.3;

  const intervals: [number, number][] = [];
  let open: number | null = null;
  levels.forEach((level, i) => {
    const time = i * FRAME_SECONDS;
    if (level >= threshold && open === null) open = time;
    if (level < threshold && open !== null) {
      intervals.push([open, time]);
      open = null;
    }
  });
  if (open !== null) intervals.push([open, duration]);

  // Pauses très courtes refermées, bruits très courts retirés.
  const merged: [number, number][] = [];
  for (const interval of intervals) {
    const last = merged[merged.length - 1];
    if (last && interval[0] - last[1] < MIN_PAUSE) last[1] = interval[1];
    else merged.push([...interval]);
  }
  const speech = merged.filter(([start, end]) => end - start >= MIN_SPEECH);
  return { duration, intervals: speech.length > 0 ? speech : [[0, duration]] };
}

// Poids d'un mot : ses lettres (harakat et signes non comptés), plus une petite part fixe.
// Pour un verset remplacé, seules les lettres arabes comptent (pas la référence « (Al Imran 102) »).
export function wordWeight(text: string, arabicOnly = false): number {
  const letters = text.match(
    arabicOnly ? /[\u0620-\u064A\u066E-\u06D3]/g : /\p{L}/gu,
  );
  return (letters?.length ?? 0) + 1.5;
}

// Point de recalage donné par l'utilisateur : le mot numéro `index` est dit à l'instant `time`
// (secondes depuis le début de l'extrait).
export type Anchor = { index: number; time: number };

// Moments de parole compris entre `from` et `to` (secondes).
function clip(speech: Speech, from: number, to: number): [number, number][] {
  return speech.intervals
    .map(([start, end]): [number, number] => [
      Math.max(start, from),
      Math.min(end, to),
    ])
    .filter(([start, end]) => end > start);
}

// Instant où l'on a parlé pendant `spoken` secondes dans ces moments de parole.
function timeAtSpoken(intervals: [number, number][], spoken: number): number {
  let left = spoken;
  for (const [start, end] of intervals) {
    // `<` : un mot qui commence juste après une pause commence après celle-ci.
    if (left < end - start) return start + left;
    left -= end - start;
  }
  return intervals.at(-1)?.[1] ?? 0;
}

// Heure de début estimée de chaque mot de l'extrait. Les mots sont répartis sur la parole selon
// leur poids ; les points de recalage (s'il y en a) coupent l'extrait en morceaux répartis à part.
export function wordStarts(
  weights: number[],
  speech: Speech,
  anchors: Anchor[] = [],
): number[] {
  const first = speech.intervals[0]?.[0] ?? 0;
  const last = speech.intervals.at(-1)?.[1] ?? speech.duration;
  const points = [
    { index: 0, time: first },
    ...anchors
      .filter((anchor) => anchor.index > 0 && anchor.index < weights.length)
      .sort((a, b) => a.index - b.index),
    { index: weights.length, time: last },
  ].filter((point, i, all) => i === 0 || point.time >= all[i - 1].time);
  const starts = new Array<number>(weights.length).fill(0);
  for (let p = 0; p + 1 < points.length; p++) {
    const { index: from, time: begin } = points[p];
    const { index: to, time: end } = points[p + 1];
    if (to <= from) continue;
    const intervals = clip(speech, begin, end);
    const spoken = intervals.reduce((sum, [a, b]) => sum + (b - a), 0);
    const total = weights
      .slice(from, to)
      .reduce((sum, weight) => sum + weight, 0);
    let cumulated = 0;
    for (let i = from; i < to; i++) {
      starts[i] =
        spoken > 0 && total > 0
          ? timeAtSpoken(intervals, (cumulated / total) * spoken)
          : begin + ((end - begin) * (i - from)) / (to - from);
      cumulated += weights[i];
    }
  }
  return starts;
}

// Numéro du mot prononcé à l'instant `time` (secondes depuis le début de l'extrait),
// ou -1 avant le premier mot. Pendant une pause, le dernier mot prononcé reste surligné.
export function wordAt(
  weights: number[],
  speech: Speech,
  time: number,
  anchors: Anchor[] = [],
): number {
  if (weights.length === 0) return -1;
  const starts = wordStarts(weights, speech, anchors);
  let index = -1;
  for (let i = 0; i < starts.length && starts[i] <= time; i++) index = i;
  return index;
}

// Instant (secondes depuis le début de l'extrait) où commence le mot numéro `index`.
export function wordStart(
  weights: number[],
  speech: Speech,
  index: number,
  anchors: Anchor[] = [],
): number {
  return wordStarts(weights, speech, anchors)[index] ?? 0;
}
