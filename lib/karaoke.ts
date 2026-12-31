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

const totalSpeech = (speech: Speech) =>
  speech.intervals.reduce((sum, [start, end]) => sum + (end - start), 0);

// Temps de parole écoulé à l'instant `time` de l'extrait.
function spokenAt(speech: Speech, time: number): number {
  let spoken = 0;
  for (const [start, end] of speech.intervals) {
    if (time <= start) break;
    spoken += Math.min(time, end) - start;
  }
  return spoken;
}

// Instant de l'extrait où l'on a parlé pendant `spoken` secondes.
function timeAtSpoken(speech: Speech, spoken: number): number {
  let left = spoken;
  for (const [start, end] of speech.intervals) {
    // `<` : un mot qui commence juste après une pause commence après celle-ci.
    if (left < end - start) return start + left;
    left -= end - start;
  }
  return speech.intervals.at(-1)?.[1] ?? 0;
}

// Numéro du mot prononcé à l'instant `time` (secondes depuis le début de l'extrait),
// ou -1 avant le premier mot.
export function wordAt(
  weights: number[],
  speech: Speech,
  time: number,
): number {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const spokenTotal = totalSpeech(speech);
  if (total <= 0 || spokenTotal <= 0 || time < (speech.intervals[0]?.[0] ?? 0))
    return -1;
  const target = (spokenAt(speech, time) / spokenTotal) * total;
  let cumulated = 0;
  for (let i = 0; i < weights.length; i++) {
    cumulated += weights[i];
    // `<=` : pendant une pause, le dernier mot prononcé reste surligné.
    if (target <= cumulated) return i;
  }
  return weights.length - 1;
}

// Instant (secondes depuis le début de l'extrait) où commence le mot numéro `index`.
export function wordStart(
  weights: number[],
  speech: Speech,
  index: number,
): number {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return 0;
  const before = weights
    .slice(0, index)
    .reduce((sum, weight) => sum + weight, 0);
  return timeAtSpoken(speech, (before / total) * totalSpeech(speech));
}
