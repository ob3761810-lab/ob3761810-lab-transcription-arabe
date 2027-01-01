// Surlignage karaoké (lib/karaoke.ts) : moments de parole et heure estimée de chaque mot.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findSpeech,
  wavSamples,
  wordAt,
  wordStart,
  wordWeight,
} from "../lib/karaoke.ts";

const RATE = 16000;
// Signal : silence (léger bruit) et « voix » (son fort), par tranches en secondes.
function signal(pattern) {
  const samples = new Int16Array(
    pattern.reduce((sum, [seconds]) => sum + seconds, 0) * RATE,
  );
  let i = 0;
  for (const [seconds, loud] of pattern) {
    for (let k = 0; k < seconds * RATE; k++, i++) {
      samples[i] = loud
        ? Math.round(8000 * Math.sin(k / 7))
        : Math.round(40 * Math.sin(k * 1.3));
    }
  }
  return samples;
}

test("moments de parole : silences repérés, durée exacte", () => {
  const speech = findSpeech(
    signal([
      [1, false],
      [2, true],
      [1, false],
      [2, true],
    ]),
    RATE,
  );
  assert.equal(speech.duration, 6);
  assert.equal(speech.intervals.length, 2);
  const [[a, b], [c, d]] = speech.intervals;
  assert.ok(Math.abs(a - 1) < 0.05 && Math.abs(b - 3) < 0.05, `${a} ${b}`);
  assert.ok(Math.abs(c - 4) < 0.05 && Math.abs(d - 6) < 0.05, `${c} ${d}`);
});

test("une pause très courte (entre deux syllabes) ne coupe pas la parole", () => {
  const speech = findSpeech(
    signal([
      [1, true],
      [0.1, false],
      [1, true],
    ]),
    RATE,
  );
  assert.equal(speech.intervals.length, 1);
});

test("mots répartis sur la parole seulement : la pause ne fait pas dériver", () => {
  const speech = {
    duration: 6,
    intervals: [
      [1, 3],
      [4, 6],
    ],
  };
  const weights = [1, 1, 1, 1]; // 4 mots de même longueur : 1 s de parole chacun
  assert.equal(wordAt(weights, speech, 0.5), -1, "avant la parole : aucun mot");
  assert.equal(wordAt(weights, speech, 1.5), 0);
  assert.equal(wordAt(weights, speech, 2.5), 1);
  assert.equal(
    wordAt(weights, speech, 3.5),
    1,
    "pendant la pause : le mot d'avant reste",
  );
  assert.equal(wordAt(weights, speech, 4.2), 2);
  assert.equal(wordAt(weights, speech, 5.9), 3);
  assert.equal(wordStart(weights, speech, 0), 1);
  assert.equal(wordStart(weights, speech, 2), 4, "3e mot : après la pause");
  assert.equal(wordStart(weights, speech, 3), 5);
});

test("poids : lettres seulement (harakat non comptées), référence d'un verset ignorée", () => {
  assert.equal(wordWeight("الصَّلَاةُ"), wordWeight("الصلاة"));
  assert.ok(wordWeight("الصلاة") > wordWeight("في"));
  assert.equal(
    wordWeight("﴿قل هو الله أحد﴾ (Al-Ikhlas 1)", true),
    wordWeight("قلهوالله أحد".replace(" ", ""), true),
  );
});

test("lecture d'un WAV 16 bits mono", () => {
  const samples = new Int16Array([0, 1000, -1000, 32767]);
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (offset, value) =>
    [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, i) => view.setInt16(44 + i * 2, value, true));
  const read = wavSamples(view.buffer);
  assert.equal(read.sampleRate, RATE);
  assert.deepEqual([...read.samples], [...samples]);
});

test("recalage : le mot indiqué commence à l'instant donné, les autres se répartissent autour", async () => {
  const { wordStarts } = await import("../lib/karaoke.ts");
  const speech = { duration: 10, intervals: [[0, 10]] };
  const weights = [1, 1, 1, 1, 1];
  // Sans recalage : 2 s par mot.
  assert.deepEqual(wordStarts(weights, speech), [0, 2, 4, 6, 8]);
  // Le 4e mot est entendu à 4 s : les 3 premiers se partagent 0-4 s, les 2 derniers 4-10 s.
  const starts = wordStarts(weights, speech, [{ index: 3, time: 4 }]);
  assert.deepEqual(starts.map((t) => Math.round(t * 100) / 100), [0, 1.33, 2.67, 4, 7]);
});

test("nombre de mots cliquables : mots, mots marqués, verset en un seul bloc", async () => {
  const { countWordUnits } = await import("../lib/text.ts");
  assert.equal(countWordUnits("قال الشيخ رحمه الله."), 4);
  assert.equal(countWordUnits("قال ⟦الشيخ⟧ ⟨رحمه⟩ الله"), 4);
  assert.equal(countWordUnits("قال تعالى: ⟪on|Al-Ikhlas 1|قُلْ هُوَ اللَّهُ أَحَدٌ|قل هو الله أحد⟫.\nثم قال"), 5);
});
