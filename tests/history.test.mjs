// Historique (lib/history.ts) : recherche, export et import. Le stockage dans le navigateur
// (IndexedDB) est vérifié dans un vrai navigateur.
import { test } from "node:test";
import assert from "node:assert/strict";
import { exportFile, matches, readExport, searchKey } from "../lib/history.ts";

const entry = {
  id: "a1",
  createdAt: 1,
  updatedAt: 2,
  name: "Cours de fiqh - leçon 3",
  source: "fichier",
  kind: "pdf",
  fileName: "akhsar.pdf",
  complete: true,
  parts: [
    "— Page 4 —\n## كِتَابُ الصَّلَاةِ\nقَالَ ⟦الْمُصَنِّفُ⟧ رَحِمَهُ اللَّهُ ⟪on|Al-Baqara 43|وَأَقِيمُوا الصَّلَاةَ|واقيموا الصلاة⟫",
  ],
  sectionLabels: ["Pages 4 à 6"],
  liteParts: [false],
  suggestions: {},
  checkFound: 1,
  title: "",
  transcribedRange: null,
  vocalizedPages: { first: 4, last: 6 },
  subReport: null,
  unvocalized: 0,
  translation: null,
};

test("recherche : avec ou sans harakat, titre, fichier, texte et versets", () => {
  assert.ok(matches(entry, "الصلاة"));
  assert.ok(matches(entry, "كتاب الصلاة"));
  assert.ok(matches(entry, "المصنف"), "mot marqué à vérifier");
  assert.ok(matches(entry, "وأقيموا"), "texte officiel d'un verset");
  assert.ok(matches(entry, "fiqh"));
  assert.ok(matches(entry, "AKHSAR"));
  assert.ok(matches(entry, ""));
  assert.ok(!matches(entry, "الزكاة"));
  assert.equal(searchKey("الصَّلَاةُ"), searchKey("الصلاه"));
});

test("export puis import : le texte revient à l'identique", async () => {
  const json = await exportFile([entry]).text();
  const [back] = readExport(json);
  assert.deepEqual(back, entry);
});

test("import : fichier étranger refusé, texte abîmé ignoré, champs manquants complétés", () => {
  assert.throws(() => readExport('{"entries": []}'));
  assert.throws(() => readExport("pas du json"));
  const json = JSON.stringify({
    app: "Harakat Nass",
    format: 1,
    entries: [
      { id: "x", name: "abîmé", updatedAt: 3, parts: "pas une liste", source: "texte", kind: "texte" },
      { id: "y", name: "minimal", updatedAt: 5, parts: ["نص"], source: "texte", kind: "texte" },
    ],
  });
  const entries = readExport(json);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, "y");
  assert.equal(entries[0].createdAt, 5);
  assert.deepEqual(entries[0].sectionLabels, []);
  assert.equal(entries[0].complete, true);
});
