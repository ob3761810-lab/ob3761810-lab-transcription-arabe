// Tests de la détection des versets du Coran (lib/quran.ts) et de leur affichage (lib/text.ts).
// Lancer avec : npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findPassages, replaceQuranInBlocks, replaceQuranPassages } from "../lib/quran.ts";
import { removeFixedMarks, removeMarks, splitMarks, toggleQuran, markWord } from "../lib/text.ts";

// Texte officiel d'un verset, lu directement dans le fichier Tanzil.
const tanzil = new Map(
  readFileSync("data/quran-simple.txt", "utf8")
    .split("\n")
    .filter((line) => /^\d+\|\d+\|/.test(line))
    .map((line) => {
      const [surah, ayah, text] = line.split("|");
      return [`${surah}:${ayah}`, text.trim()];
    }),
);
const verse = (surah, ayah) => tanzil.get(`${surah}:${ayah}`);

// Le seul passage trouvé dans `text` (échoue s'il y en a 0 ou plusieurs).
function onlyPassage(text) {
  const passages = findPassages(text);
  assert.equal(passages.length, 1, `attendu 1 passage, trouvé ${passages.length}`);
  return passages[0];
}

test("le fichier Tanzil est complet (6236 versets)", () => {
  assert.equal(tanzil.size, 6236);
});

test("verset complet : remplacé par le texte officiel avec sa référence", () => {
  const ai = "قال الله تعالى: يا أيها الذين آمنوا كتب عليكم الصيام كما كتب على الذين من قبلكم لعلكم تتقون. وهذا في رمضان.";
  const passage = onlyPassage(ai);
  assert.equal(passage.reference, "Al-Baqara 183");
  assert.equal(passage.official, verse(2, 183));
  const result = replaceQuranPassages(ai);
  // Le texte autour n'est pas modifié.
  assert.ok(result.startsWith("قال الله تعالى: ⟪on|Al-Baqara 183|"));
  assert.ok(result.endsWith("⟫. وهذا في رمضان."));
});

test("verset partiel : marqué « extrait »", () => {
  const ai = "واعلموا أن الله لا إله إلا هو الحي القيوم لا تأخذه سنة ولا نوم وهذا من آية الكرسي";
  const passage = onlyPassage(ai);
  assert.equal(passage.reference, "Al-Baqara 255 (extrait)");
  assert.ok(verse(2, 255).startsWith(passage.official));
});

test("plusieurs versets d'affilée : une seule référence de début à fin", () => {
  const ai = "الرحمن علم القرآن خلق الإنسان علمه البيان الشمس والقمر بحسبان";
  const passage = onlyPassage(ai);
  assert.equal(passage.reference, "Ar-Rahman 1-5");
  const expected = [1, 2, 3, 4, 5].map((ayah) => verse(55, ayah)).join(" ");
  // La basmala de tête du verset 1 n'a pas été dite : elle n'est pas ajoutée.
  assert.equal(passage.official, expected.split(" ").slice(4).join(" "));
});

test("sourate entière précédée de la basmala", () => {
  const ai = "بسم الله الرحمن الرحيم قل هو الله أحد الله الصمد لم يلد ولم يولد ولم يكن له كفوا أحد";
  const passage = onlyPassage(ai);
  assert.equal(passage.reference, "Al-Ikhlas 1-4");
  assert.equal(passage.official, [1, 2, 3, 4].map((ayah) => verse(112, ayah)).join(" "));
});

test("verset avec 1 erreur de transcription (une lettre fausse) : corrigé", () => {
  const ai = "الله لا إله إلا هو الحي القيون لا تأخذه سنة ولا نوم له ما في السماوات وما في الأرض";
  const passage = onlyPassage(ai);
  assert.equal(passage.reference, "Al-Baqara 255 (extrait)");
  // Le mot faux « القيون » est remplacé par le texte officiel (« الْقَيُّومُ »).
  assert.ok(verse(2, 255).startsWith(passage.official));
  assert.ok(!passage.official.includes("القيون"));
});

test("verset avec 2 erreurs (une lettre fausse et un mot oublié) : corrigé", () => {
  // « مِن » oublié, et « تتقون » mal entendu en « تتقوم ».
  const ai = "يا أيها الذين آمنوا كتب عليكم الصيام كما كتب على الذين قبلكم لعلكم تتقوم";
  const passage = onlyPassage(ai);
  assert.equal(passage.reference, "Al-Baqara 183");
  assert.equal(passage.official, verse(2, 183));
});

test("phrases ordinaires qui ressemblent à des versets : PAS remplacées", () => {
  const ordinary = [
    // Formule présente dans de nombreux versets, avec des terminaisons différentes.
    "إن الله على كل شيء قدير وهذا معروف عند الجميع",
    // Début de verset, puis une phrase qui n'est pas dans le Coran.
    "يا أيها الناس اتقوا الله في أعمالكم وأحسنوا إلى جيرانكم",
    // Verset court très courant dans les discours (présent à plusieurs endroits).
    "الحمد لله رب العالمين والصلاة والسلام على رسول الله",
    // Verset court répété 31 fois dans Ar-Rahman, cité seul.
    "قال تعالى: فبأي آلاء ربكما تكذبان",
  ];
  for (const text of ordinary) {
    assert.deepEqual(findPassages(text), [], text);
    assert.equal(replaceQuranPassages(text), text);
  }
});

test("texte sans aucun verset : inchangé", () => {
  const text = "اليوم نتكلم عن منهج السلف في طلب العلم.\nAujourd'hui nous parlons de la méthode des salaf.";
  assert.deepEqual(findPassages(text), []);
  assert.equal(replaceQuranPassages(text), text);
});

test("isti'adha : formule, sans numéro de verset ; basmala d'ouverture : texte de l'auteur", () => {
  const result = replaceQuranPassages("أعوذ بالله من الشيطان الرجيم.\nبسم الله الرحمن الرحيم. نبدأ الدرس");
  assert.ok(result.includes("⟪on|Isti'adha (formule, pas un verset)|أَعُوذُ بِاللَّهِ مِنَ الشَّيْطَانِ الرَّجِيمِ|"));
  // La basmala qui ouvre le cours n'est pas une récitation : rien n'est remplacé.
  assert.ok(result.endsWith("\nبسم الله الرحمن الرحيم. نبدأ الدرس"));
});

test("ouverture « بسم الله الرحمن الرحيم الحمد لله رب العالمين » : pas un verset", () => {
  const opening = "بِسْمِ اللَّهِ الرَّحْمَنِ الرَّحِيمِ الْحَمْدُ لِلَّهِ رَبِّ الْعَالَمِينَ، وَأَشْهَدُ أَنْ لَا إِلَهَ إِلَّا اللَّهُ";
  assert.deepEqual(findPassages(opening), []);
  // Annoncée comme citation, ou récitation d'al-Fātiḥa qui continue : c'est bien un verset.
  const cited = findPassages("قال تعالى: بسم الله الرحمن الرحيم الحمد لله رب العالمين");
  assert.deepEqual(cited.map((passage) => passage.reference), ["Al-Fatiha 1-2"]);
  const recited = findPassages(
    "ثم قرأ: بسم الله الرحمن الرحيم الحمد لله رب العالمين الرحمن الرحيم مالك يوم الدين",
  );
  assert.deepEqual(recited.map((passage) => passage.reference), ["Al-Fatiha 1-4"]);
});

test("invocation après « اللهم » : mots du Coran, mais pas un verset", () => {
  const dua = "اللَّهُمَّ لَا عِلْمَ لَنَا إِلَّا مَا عَلَّمْتَنَا، اللَّهُمَّ عَلِّمْنَا مَا يَنْفَعُنَا";
  assert.deepEqual(findPassages(dua), []);
  assert.deepEqual(findPassages("اللهم ربنا آتنا في الدنيا حسنة وفي الآخرة حسنة وقنا عذاب النار"), []);
  // Le même passage annoncé comme citation du Coran reste un verset.
  const cited = findPassages("قال تعالى: لا علم لنا إلا ما علمتنا");
  assert.deepEqual(cited.map((passage) => passage.reference), ["Al-Baqara 32 (extrait)"]);
  // Une fin de phrase avant le passage coupe le lien avec « اللهم ».
  const after = findPassages("نسأل الله العافية، اللهم آمين. قل هو الله أحد الله الصمد");
  assert.deepEqual(after.map((passage) => passage.reference), ["Al-Ikhlas 1-2"]);
});

test("basmala citée au milieu d'une phrase (« بإسم ») : PAS remplacée, lettres de l'auteur gardées", () => {
  const author = "أي أنظم الأشياء الآتية متبركاً بإسم الله الرحمن الرحيم";
  assert.deepEqual(findPassages(author), []);
  assert.equal(replaceQuranPassages(author), author);
  // Même écrite correctement (« بسم »), au milieu d'une phrase elle n'est pas remplacée.
  const correct = "أي أنظم الأشياء الآتية متبركاً بسم الله الرحمن الرحيم";
  assert.equal(replaceQuranPassages(correct), correct);
  // En titre (ouverture d'un livre ou d'un chapitre), elle reste aussi le texte de l'auteur.
  const title = replaceQuranInBlocks(`## بسم الله الرحمن الرحيم\n${author}`);
  assert.equal(title, `## بسم الله الرحمن الرحيم\n${author}`);
});

test("formule courte : aucune lettre changée si elle n'est pas exactement identique", () => {
  // « قل هو الله احد » (4 mots, verset entier) avec une lettre fausse : pas remplacée.
  const text = "ثم قرأ قل هو الله أخد";
  assert.equal(replaceQuranPassages(text), text);
  // Exactement identique : remplacée.
  assert.ok(replaceQuranPassages("ثم قرأ قل هو الله أحد").includes("⟪on|Al-Ikhlas 1|"));
});

test("détection bloc par bloc : jamais dans un vers de poésie, jamais à cheval sur deux blocs", () => {
  const text = "@@ قل هو الله أحد الله الصمد ‖ لم يلد ولم يولد ولم يكن له كفوا أحد\nنص عادي";
  assert.equal(replaceQuranInBlocks(text), text);
});

test("annuler puis rétablir un remplacement ; exports et relecture", () => {
  const replaced = replaceQuranPassages("قال تعالى قل هو الله أحد الله الصمد لم يلد ولم يولد ولم يكن له كفوا أحد");
  const [, quran] = splitMarks(replaced);
  assert.equal(quran.kind, "quran");
  assert.equal(quran.on, true);
  assert.equal(quran.reference, "Al-Ikhlas 1-4");
  // Annulé : c'est le texte de l'IA qui est affiché.
  const undone = toggleQuran(replaced, 0);
  assert.equal(splitMarks(undone)[1].text, "قل هو الله أحد الله الصمد لم يلد ولم يولد ولم يكن له كفوا أحد");
  assert.equal(toggleQuran(undone, 0), replaced);
  // Traduction : le texte officiel, sans marques.
  assert.ok(removeMarks(replaced).includes(verse(112, 2)));
  // Relecture par l'IA : le verset officiel n'est pas envoyé.
  assert.ok(!removeFixedMarks(replaced).includes(verse(112, 2)));
  // La relecture ne met jamais un mot du verset en rouge.
  assert.ok(!markWord(replaced, "اللَّهُ").includes("⟦"));
});

test("rapidité : un long texte est analysé en moins d'une seconde", () => {
  const block =
    "اليوم نتكلم عن منهج السلف في طلب العلم. قال تعالى: الرحمن علم القرآن خلق الإنسان علمه البيان. " +
    "ثم قال الشيخ إن العلم نور والجهل ظلام والطالب يجتهد في طلب العلم ليلا ونهارا. ";
  const long = block.repeat(400); // environ 14 000 mots
  findPassages("تحميل"); // le fichier est chargé une fois (comme au premier appel du serveur)
  const start = performance.now();
  const passages = findPassages(long);
  const seconds = (performance.now() - start) / 1000;
  console.log(`  ${long.split(" ").length} mots analysés en ${seconds.toFixed(3)} s, ${passages.length} passages`);
  assert.equal(passages.length, 400);
  assert.ok(seconds < 1, `trop lent : ${seconds} s`);
});

test("correction d'un mot ordinaire (non signalé) : il devient « corrigé »", async () => {
  const { splitWords, replaceRange } = await import("../lib/text.ts");
  const text = "قَالَ الشَّيْخُ: الْعِلْمُ نُورٌ";
  const word = splitWords(text).filter((piece) => piece.word)[2];
  assert.equal(word.text, "الْعِلْمُ");
  const corrected = replaceRange(text, word.start, word.start + word.text.length, "الْعِلْمَ");
  assert.equal(corrected, "قَالَ الشَّيْخُ: ⟨الْعِلْمَ⟩ نُورٌ");
  assert.equal(splitMarks(corrected)[1].kind, "fixed");
});

// Suppression d'un mot ajouté par erreur (fenêtre de correction, « Supprimer ce mot »).
test("suppression d'un mot : le mot et un seul espace disparaissent, la ponctuation reste", async () => {
  const { removeRange, removeMark, splitWords } = await import("../lib/text.ts");
  const at = (text, word) => text.indexOf(word);
  const text = "قَالَ الشَّيْخُ هُنَا رَحِمَهُ اللَّهُ";
  const extra = at(text, "هُنَا");
  assert.equal(removeRange(text, extra, extra + "هُنَا".length), "قَالَ الشَّيْخُ رَحِمَهُ اللَّهُ");
  // Dernier mot de la phrase, suivi d'une ponctuation : l'espace d'avant est retiré.
  const ponct = "قَالَ الشَّيْخُ هُنَا، ثُمَّ";
  const p = at(ponct, "هُنَا");
  assert.equal(removeRange(ponct, p, p + "هُنَا".length), "قَالَ الشَّيْخُ، ثُمَّ");
  // Mot marqué (à vérifier ⟦ ⟧ ou corrigé ⟨ ⟩) : supprimé avec ses marques, les autres restent.
  const marked = "قَالَ ⟦هُنَا⟧ الشَّيْخُ ⟨رَحِمَهُ⟩ اللَّهُ";
  assert.equal(removeMark(marked, 0), "قَالَ الشَّيْخُ ⟨رَحِمَهُ⟩ اللَّهُ");
  assert.equal(removeMark(marked, 1), "قَالَ ⟦هُنَا⟧ الشَّيْخُ اللَّهُ");
  // Position d'un mot ordinaire telle que la page la donne (splitWords).
  const word = splitWords(text).filter((piece) => piece.word)[2];
  assert.equal(word.text, "هُنَا");
  assert.equal(removeRange(text, word.start, word.start + word.text.length), "قَالَ الشَّيْخُ رَحِمَهُ اللَّهُ");
});

// Verset coupé entre deux extraits de 2 minutes (al-Mā'ida 3) : réuni à la fin du premier extrait.
test("verset coupé entre deux extraits : réuni avant le repère de temps", async () => {
  const { joinQuranAcross, replaceQuranPassages } = await import("../lib/quran.ts");
  const first = replaceQuranPassages("وأنزل عليه في ذلك: اليوم أكملت لكم دينكم وأتممت عليكم نعمتي.");
  const second = replaceQuranPassages("ورضيت لكم الإسلام دينا. قال أبو ذر رضي الله عنه");
  assert.ok(first.includes("Al-Ma'ida 3"));
  const [before, after] = joinQuranAcross(first, second);
  assert.match(before, /^وأنزل عليه في ذلك: ⟪on\|Al-Ma'ida 3[^|]*\|[^|]*الْإِسْلَامَ دِينًا[^|]*\|[^⟫]*⟫\.$/);
  assert.equal(after, "قال أبو ذر رضي الله عنه");
  // Morceaux trop courts pour être reconnus seuls de chaque côté.
  const [a, b] = joinQuranAcross("قال تعالى: قل هو الله", "أحد الله الصمد لم يلد ولم يولد. ثم قال");
  assert.match(a, /⟪on\|Al-Ikhlas 1-3\|/);
  assert.equal(b, "ثم قال");
  // Aucun verset à cheval : textes inchangés.
  assert.deepEqual(joinQuranAcross(first, "قال أبو ذر رضي الله عنه"), [first, "قال أبو ذر رضي الله عنه"]);
  assert.deepEqual(joinQuranAcross("قال الشيخ", "ثم ذكر المسألة"), ["قال الشيخ", "ثم ذكر المسألة"]);
});

test("sourate récitée depuis sa basmala (autre qu'al-Fātiḥa) : toujours un verset", () => {
  const recited = findPassages("ثم قرأ بسم الله الرحمن الرحيم قل هو الله أحد الله الصمد لم يلد ولم يولد");
  assert.equal(recited.length, 1);
  assert.match(recited[0].reference, /^Al-Ikhlas 1-3/);
  // Même court : la basmala et le premier verset d'une autre sourate.
  const short = findPassages("ثم قرأ بسم الله الرحمن الرحيم قل هو الله أحد الله الصمد");
  assert.deepEqual(short.map((passage) => passage.reference), ["Al-Ikhlas 1-2"]);
});
