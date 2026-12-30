// Tests de la structure des PDF (lib/document.ts) : blocs typés, vocalisation vérifiée.
// Lancer avec : npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  applyVocalized,
  alignVocalized,
  blockTexts,
  checkVocalized,
  countBlocks,
  pagesToText,
  parseStructure,
} from "../lib/document.ts";
import { plainLines, splitVerse } from "../lib/text.ts";

// Réponse type de l'IA pour la page de test (tests/fixtures/charh-test.pdf) :
// un titre, 3 paragraphes de prose, 4 vers en deux hémistiches.
const STRUCTURE = JSON.parse(
  readFileSync(new URL("./fixtures/charh-test-structure.json", import.meta.url), "utf8"),
);

test("structure : types gardés, paragraphe d'un seul tenant (retours à la ligne recollés)", () => {
  const pages = parseStructure(STRUCTURE, 12);
  assert.equal(pages[0].page, 12);
  assert.equal(pages[0].blocks.length, 8);
  assert.ok(!pages[0].blocks[1].text.includes("\n"), "un paragraphe = une seule ligne");
  const text = pagesToText(pages);
  assert.deepEqual(countBlocks(text), { titre: 1, paragraphe: 3, vers: 4, note: 0 });
  assert.ok(text.startsWith("— Page 12 —\n## بسم الله الرحمن الرحيم\n"));
  // Vers : sadr et ʿajuz séparés.
  const verse = text.split("\n").find((line) => line.startsWith("@@ "));
  assert.deepEqual(splitVerse(verse.slice(3)), {
    sadr: "يقول راجي رحمة الغفور",
    ajuz: "دوماً سليمان هو الجمزوري",
    ajuzStart: "يقول راجي رحمة الغفور ‖ ".length,
  });
});

// Ajoute des harakat (simulées) sans changer les mots.
const vocalize = (text) => text.replace(/الله/g, "اللَّهِ").replace(/الغفور/g, "الغَفُورِ");

test("vocalisation correcte : même nombre de blocs, même ordre, harakat appliquées", () => {
  const pages = parseStructure(STRUCTURE, 1);
  const texts = blockTexts(pages);
  assert.equal(texts.length, 12); // 1 titre + 3 paragraphes + 4 vers × 2 hémistiches
  const result = applyVocalized(pages, texts.map(vocalize));
  assert.equal(result.ok, true);
  assert.equal(result.failed, 0);
  assert.deepEqual(
    result.pages[0].blocks.map((block) => block.type),
    pages[0].blocks.map((block) => block.type),
  );
  assert.equal(result.pages[0].blocks[2].sadr, "يقول راجي رحمة الغَفُورِ");
});

test("vocalisation qui fusionne deux blocs : harakat appliquées, mêmes blocs dans le même ordre", () => {
  const pages = parseStructure(STRUCTURE, 1);
  const texts = blockTexts(pages).map(vocalize);
  const merged = [texts[0], `${texts[1]} ${texts[2]}`, ...texts.slice(3)];
  const result = applyVocalized(pages, merged);
  assert.equal(result.ok, true);
  assert.equal(result.failed, 0);
  assert.deepEqual(
    result.pages[0].blocks.map((block) => block.type),
    pages[0].blocks.map((block) => block.type),
  );
  assert.equal(result.pages[0].blocks[2].sadr, "يقول راجي رحمة الغَفُورِ");
  assert.ok(result.pages[0].blocks[1].text.includes("اللَّهِ"));
});

test("vocalisation qui coupe un bloc en deux : harakat appliquées, le bloc reste entier", () => {
  const pages = parseStructure(STRUCTURE, 1);
  const texts = blockTexts(pages).map(vocalize);
  const [first, ...rest] = texts[1].split(" . ");
  const result = applyVocalized(pages, [texts[0], first, rest.join(" . "), ...texts.slice(2)]);
  assert.equal(result.failed, 0);
  assert.equal(result.pages[0].blocks.length, pages[0].blocks.length);
  assert.ok(result.pages[0].blocks[1].text.includes("وابتدأت"), "le paragraphe reste entier");
});

test("sous-titres automatiques : l'IA réunit des mots (« ال كل » → « آلِ كُلٍّ ») et deux paragraphes", () => {
  const originals = [
    "وعلى جميع الانبياء والمرسلين وعلى ال كل وصحبه اجمعين",
    "وبعد فهذا مختصر في الفقه على المذهب الاحمد",
  ];
  // L'IA a réuni les deux paragraphes, et écrit « آلِ كُلٍّ » à la place de « ال كل ».
  const answer = [
    "وَعَلَى جَمِيعِ الْأَنْبِيَاءِ وَالْمُرْسَلِينَ وَعَلَى آلِ كُلٍّ وَصَحْبِهِ أَجْمَعِينَ وَبَعْدُ فَهَذَا مُخْتَصَرٌ فِي الْفِقْهِ عَلَى الْمَذْهَبِ الْأَحْمَدِ",
  ];
  const { texts, failed } = alignVocalized(originals, answer);
  assert.equal(failed, 0);
  assert.equal(texts.length, 2, "deux paragraphes, comme à l'origine");
  assert.ok(texts[0].startsWith("وَعَلَى جَمِيعِ الْأَنْبِيَاءِ"));
  assert.ok(texts[1].startsWith("وَبَعْدُ فَهَذَا"));
});

test("vocalisation qui change une lettre (« بإسم » → « بِسْمِ ») : harakat gardées, mot de l'auteur en rouge", () => {
  const pages = parseStructure(STRUCTURE, 1);
  const texts = blockTexts(pages).map(vocalize);
  texts[1] = texts[1].replace("بإسم", "بِسْمِ");
  const result = applyVocalized(pages, texts);
  assert.equal(result.ok, true);
  assert.equal(result.failed, 0);
  assert.equal(result.flagged, 1);
  const paragraph = result.pages[0].blocks[1].text;
  assert.ok(paragraph.includes("⟦بإسم⟧"), "les lettres de l'auteur sont gardées, en rouge");
  assert.ok(paragraph.includes("اللَّهِ"), "le reste du bloc garde ses harakat");
});

test("vocalisation qui réécrit un bloc : ce bloc reste tel quel (sans harakat)", () => {
  const pages = parseStructure(STRUCTURE, 1);
  const texts = blockTexts(pages).map(vocalize);
  texts[6] = "أَيْ قَالَ الشَّيْخُ إِنَّ اللَّهَ يَغْفِرُ الذُّنُوبَ جَمِيعًا";
  const result = applyVocalized(pages, texts);
  assert.equal(result.failed, 1);
  assert.equal(result.pages[0].blocks[4].text, pages[0].blocks[4].text);
});

test("structure mal remplie par l'IA : aucun texte perdu, moitiés de vers réunies, tatweel retiré", () => {
  // Cas réel (ESSAIE.pdf) : paragraphe rangé comme « vers » avec un champ « text », vers rendu
  // en deux moitiés séparées, mot étiré « الأشـــــاء », type inconnu.
  const pages = parseStructure(
    {
      pages: [
        {
          page: 1,
          blocks: [
            { type: "paragraphe", text: "أي أنظم الأشـــــاء الآتـــــة" },
            { type: "vers", sadr: "يقول راجي رحمة الغفور", ajuz: "" },
            { type: "vers", sadr: "", ajuz: "دوماً سليمان هو الجمزوري" },
            { type: "vers", text: "أي ( يقول ) مؤمل إحسان ربه الغفور" },
            { type: "paragraphe", sadr: "(الحمد لله) أي الثناء الحسن" },
            { type: "inconnu", text: "(مصلياً) أي طالباً من الله" },
          ],
        },
      ],
    },
    1,
  );
  const text = pagesToText(pages);
  assert.ok(text.includes("أي أنظم الأشاء الآتة"), "tatweel retiré");
  assert.ok(text.includes("@@ يقول راجي رحمة الغفور ‖ دوماً سليمان هو الجمزوري"), "vers réuni");
  for (const kept of ["مؤمل إحسان ربه الغفور", "(الحمد لله) أي الثناء الحسن", "(مصلياً) أي طالباً من الله"]) {
    assert.ok(text.includes(kept), `texte gardé : ${kept}`);
  }
  assert.deepEqual(countBlocks(text), { titre: 0, paragraphe: 4, vers: 1, note: 0 });
});

test("vers rendu deux fois par l'IA (une moitié + le vers entier) : un seul vers, bien coupé", () => {
  // Cas réel (2e essai sur ESSAIE.pdf) : « sadr » rempli, « ajuz » vide, et le vers entier dans « text ».
  const pages = parseStructure(
    {
      pages: [
        {
          page: 1,
          blocks: [
            {
              type: "vers",
              sadr: "يقول راجي رحمة الغفور",
              ajuz: "",
              text: "يقول راجي رحمة الغفور دوماً سليمان هو الجمزوري",
            },
            { type: "vers", text: "الحمد لله مصلياً على محمد وآله ومن تلا" },
            { type: "vers", sadr: "", ajuz: "في النون والتنوين والمدود", text: "وبعد هذا النظم للمريد في النون والتنوين والمدود" },
            { type: "paragraphe", text: "أي يقول مؤمل إحسان ربه الغفور" },
          ],
        },
      ],
    },
    1,
  );
  const text = pagesToText(pages);
  assert.deepEqual(text.split("\n").slice(1), [
    "@@ يقول راجي رحمة الغفور ‖ دوماً سليمان هو الجمزوري",
    "@@ الحمد لله مصلياً على ‖ محمد وآله ومن تلا",
    "@@ وبعد هذا النظم للمريد ‖ في النون والتنوين والمدود",
    "أي يقول مؤمل إحسان ربه الغفور",
  ]);
});

test("vers écrits « sadr *** ʿajuz » : coupés à la marque, deux vers réunis séparés, répétitions retirées", () => {
  // Page « أقسام المد اللازم » (3e essai) avec le nouveau format demandé à l'IA.
  const pages = parseStructure(
    {
      pages: [
        {
          page: 1,
          blocks: [
            { type: "titre", text: "أقسام المد اللازم" },
            // Deux vers réunis dans un seul bloc : 3 marques → deux vers.
            {
              type: "vers",
              text: "أقسام لازم لديهم أربعة *** وتلك كلمي وحرفي معه *** كلاهما مخفف مثقل *** فهذه أربعة تفصل",
            },
            // Les mêmes vers redonnés une seconde fois : retirés.
            { type: "vers", text: "كلاهما مخفف مثقل *** فهذه أربعة تفصل" },
            { type: "paragraphe", text: "أشرت إلى أن المد اللازم ينقسم عند القراء على أربعة أقسام" },
            { type: "vers", text: "فإن بكلمة سكون اجتمع *** مع حرف مد فهو كلمي وقع" },
          ],
        },
      ],
    },
    1,
  );
  assert.deepEqual(pagesToText(pages).split("\n").slice(1), [
    "## أقسام المد اللازم",
    "@@ أقسام لازم لديهم أربعة ‖ وتلك كلمي وحرفي معه",
    "@@ كلاهما مخفف مثقل ‖ فهذه أربعة تفصل",
    "أشرت إلى أن المد اللازم ينقسم عند القراء على أربعة أقسام",
    "@@ فإن بكلمة سكون اجتمع ‖ مع حرف مد فهو كلمي وقع",
  ]);
});

test("vers répété par l'IA sous une autre forme (ancien format) : la copie est retirée", () => {
  // Cas réel du 3e essai : le 2e bloc redonnait les deux premiers vers d'un seul tenant.
  const pages = parseStructure(
    {
      pages: [
        {
          page: 1,
          blocks: [
            { type: "vers", sadr: "أقسام لازم لديهم أربعة", ajuz: "وتلك كلمي وحرفي معه" },
            { type: "vers", sadr: "كلاهما مخفف مثقل", ajuz: "فهذه أربعة تفصل" },
            { type: "vers", text: "أقسام لازم لديهم أربعة وتلك كلمي وحرفي معه كلاهما مخفف مثقل فهذه أربعة تفصل" },
          ],
        },
      ],
    },
    1,
  );
  assert.equal(countBlocks(pagesToText(pages)).vers, 2);
});

test("sous-titres automatiques sans hamza (« اشهد ان لا اله الا الله ») : harakat acceptées", () => {
  // Phrases réelles d'une transcription YouTube automatique (cours « دليل الطالب »).
  const cases = [
    ["واشهد ان لا اله الا الله وحده لا شريك له", "وَأَشْهَدُ أَنْ لَا إِلَهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ"],
    ["وهذا لا يكاد يوجد الا في القليل من المختصرات كل مساله", "وَهَذَا لَا يَكَادُ يُوجَدُ إِلَّا فِي الْقَلِيلِ مِنَ الْمُخْتَصَرَاتِ كُلُّ مَسْأَلَةٍ"],
    ["وهو اخر القضاه في مصر", "وَهُوَ آخِرُ الْقُضَاةِ فِي مِصْرَ"],
    ["والله اسال ان ينفع به", "وَاللَّهَ أَسْأَلُ أَنْ يَنْفَعَ بِهِ"],
  ];
  for (const [before, after] of cases) {
    const checked = checkVocalized(before, after);
    assert.ok(checked, before);
    assert.equal(checked.flagged, 0, before);
    assert.equal(checked.text, after);
  }
});

test("traduction : vers écrits « sadr — ʿajuz », sans préfixes de mise en page", () => {
  const text = pagesToText(parseStructure(STRUCTURE, 1));
  const plain = plainLines(text);
  assert.ok(!/@@|##|— Page/.test(plain));
  assert.ok(plain.includes("يقول راجي رحمة الغفور — دوماً سليمان هو الجمزوري"));
});

test("partie à transcrire : heures tapées par l'utilisateur", async () => {
  const { parseClock } = await import("../lib/text.ts");
  assert.equal(parseClock("12:30"), 750);
  assert.equal(parseClock("1:02:03"), 3723);
  assert.equal(parseClock("12"), 720); // un nombre seul = des minutes
  assert.equal(parseClock(" 0:05 "), 5);
  assert.equal(parseClock("12.30"), 750);
  assert.equal(parseClock("12h30"), 750);
  for (const wrong of ["", "abc", "12:75", "1:2:3:4", "-5"]) assert.equal(parseClock(wrong), null, wrong);
});

// Choix des pages d'un PDF (lib/pdf.ts) : seules les pages demandées sont envoyées,
// avec leurs vrais numéros, en paquets de 3 pages au plus.
test("PDF : seules les pages choisies sont découpées, avec leurs vrais numéros", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const { countPdfPages, splitPdf } = await import("../lib/pdf.ts");
  const document = await PDFDocument.create();
  for (let i = 0; i < 20; i++) document.addPage([200, 200]);
  const file = new Blob([await document.save()], { type: "application/pdf" });

  assert.equal(await countPdfPages(file), 20);
  const pages = (chunks) => chunks.map(({ firstPage, lastPage }) => [firstPage, lastPage]);
  assert.deepEqual(pages(await splitPdf(file, { first: 12, last: 12 })), [[12, 12]]);
  assert.deepEqual(pages(await splitPdf(file, { first: 12, last: 16 })), [[12, 14], [15, 16]]);
  // Fin au-delà du document : on s'arrête à la dernière page.
  assert.deepEqual(pages(await splitPdf(file, { first: 19, last: 40 })), [[19, 20]]);
  // Sans choix : tout le document, comme avant.
  assert.equal((await splitPdf(file)).length, 7);
  const one = await PDFDocument.load(await (await splitPdf(file, { first: 5, last: 5 }))[0].blob.arrayBuffer());
  assert.equal(one.getPageCount(), 1);
});

// Versets du Coran pris par l'IA pour des vers (khutbat al-hāja, écrite en prose dans le livre) :
// remis en un seul paragraphe, puis remplacés par le texte officiel avec leur référence.
// Les vrais vers du livre de test restent des vers.
test("versets pris pour des vers : remis en paragraphe, texte officiel, vrais vers inchangés", async () => {
  const { quranVersesToProse } = await import("../lib/document.ts");
  const { isMostlyQuran, replaceQuranInBlocks } = await import("../lib/quran.ts");
  const poem = parseStructure(STRUCTURE, 12)[0].blocks.filter((block) => block.type === "vers");
  assert.ok(poem.length > 0);
  const pages = [
    {
      page: 5,
      blocks: [
        { type: "paragraphe", text: "إن الحمد لله نحمده ونستعينه ونستغفره" },
        {
          type: "vers",
          sadr: "يأيها الذين آمنوا اتقوا الله حق تقاته ولا تموتن إلا وأنتم مسلمون",
          ajuz: "يأيها الناس اتقوا ربكم الذي خلقكم من نفس واحدة وخلق منها زوجها وبث منهما رجالا كثيرا ونساء واتقوا الله الذي تساءلون به والأرحام إن الله كان عليكم رقيبا",
        },
        {
          type: "vers",
          sadr: "يأيها الذين آمنوا اتقوا الله وقولوا قولا سديدا",
          ajuz: "يصلح لكم أعمالكم ويغفر لكم ذنوبكم ومن يطع الله ورسوله فقد فاز فوزا عظيما",
        },
        ...poem,
      ],
    },
  ];
  const fixed = quranVersesToProse(pages, isMostlyQuran)[0].blocks;
  assert.equal(fixed[0].type, "paragraphe");
  assert.equal(fixed[1].type, "paragraphe", "les deux « vers » coraniques forment un seul paragraphe");
  assert.ok(fixed[1].text.startsWith("يأيها الذين آمنوا اتقوا الله حق تقاته"));
  assert.ok(fixed[1].text.endsWith("فقد فاز فوزا عظيما"));
  assert.equal(fixed.length, 2 + poem.length, "les vrais vers restent des vers");
  assert.ok(fixed.slice(2).every((block) => block.type === "vers"));

  const text = replaceQuranInBlocks(pagesToText([{ page: 5, blocks: fixed }]));
  for (const reference of ["Al Imran 102", "An-Nisa 1", "Al-Ahzab 70-71"]) {
    assert.ok(text.includes(reference), `référence ${reference} attendue`);
  }

  // Un vers avec ﴿ ﴾ (l'IA a gardé les parenthèses) : paragraphe aussi.
  const bracket = quranVersesToProse(
    [{ page: 1, blocks: [{ type: "vers", sadr: "﴿قل هو الله أحد﴾", ajuz: "" }] }],
    () => false,
  )[0].blocks;
  assert.equal(bracket[0].type, "paragraphe");
});

test("écriture coranique « يأيها » en un mot : verset complet reconnu (pas un extrait)", async () => {
  const { findPassages } = await import("../lib/quran.ts");
  const text = "يَٰٓأَيُّهَا الذين آمنوا اتقوا الله حق تقاته ولا تموتن إلا وأنتم مسلمون";
  const [passage] = findPassages(text);
  assert.equal(passage.reference, "Al Imran 102");
  assert.equal(passage.start, 0, "le mot « يأيها » fait partie du passage");
});
