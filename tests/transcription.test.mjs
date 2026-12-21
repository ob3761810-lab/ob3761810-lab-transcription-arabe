// Tests de la mise en paragraphes des transcriptions d'audio (lib/text.ts).
// Lancer avec : npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { joinCutSentence, toParagraphs } from "../lib/text.ts";

const words = (text) => text.split(/\s+/).filter(Boolean);

// Début réel d'une transcription (« الثلث الأخير من العمر ») : l'IA allait à la ligne à chaque pause.
const LIGNES = `إن الحمد لله نحمده ونستعينه ونستغفره،
ونعوذ بالله من شرور أنفسنا ومن سيئات أعمالنا،
من يهده الله فلا مضل له، ومن يضلل فلا هادي له،
وأشهد أن لا إله إلا الله وحده لا شريك له،
وأشهد أن محمدا عبده ورسوله.
أما بعد،
فقد شاء الله تعالى أن تكون أعمار هذه الأمة قصيرة في ظاهرها،
طويلة غنية حافلة في باطنها.
ومن رحمة الله بهذه الأمة
أن جعلهم في آخر الزمان وضاعف لهم الثواب.
فقد ثبت
أن متوسط أعمار بعض الأمم السابقة
ألف عام.
فقد مكث نوح عليه الصلاة والسلام في الدعوة ألف سنة إلا خمسين عاما،
والله أعلم كم عاش.`;

test("lignes coupées au milieu des phrases : recollées en paragraphes, aucun mot perdu", () => {
  const result = toParagraphs(LIGNES);
  const paragraphs = result.split("\n");
  assert.ok(paragraphs.length >= 2 && paragraphs.length <= 3, `${paragraphs.length} paragraphes`);
  assert.deepEqual(words(result), words(LIGNES), "mêmes mots, dans le même ordre");
  // Chaque paragraphe finit à une fin de phrase, jamais au milieu (« ومن رحمة الله بهذه الأمة »).
  for (const paragraph of paragraphs) assert.match(paragraph, /[.؟!]$/, paragraph);
  assert.ok(result.includes("ومن رحمة الله بهذه الأمة أن جعلهم في آخر الزمان"));
  assert.ok(result.includes("فقد ثبت أن متوسط أعمار بعض الأمم السابقة ألف عام."));
});

test("paragraphes donnés par l'IA (ligne vide) : gardés", () => {
  const text = "الجملة الأولى.\nالجملة الثانية.\n\nفقرة جديدة هنا.";
  assert.equal(toParagraphs(text), "الجملة الأولى. الجملة الثانية.\nفقرة جديدة هنا.");
});

test("changement de langue (arabe / français) : nouveau paragraphe", () => {
  const text = "قال الشيخ رحمه الله.\nAujourd'hui nous parlons de la patience.";
  assert.equal(toParagraphs(text).split("\n").length, 2);
});

test("phrase coupée entre deux extraits de 2 minutes : recollée avant le repère", () => {
  // Cas réel : « فعملت اليهود إلى نصف النهار... » | 2:00 | « على قيراط قيراط، ثم قال... »
  const previous = "ثم قال: من يعمل لي إلى نصف النهار على قيراط قيراط؟ فعملت اليهود إلى نصف النهار...";
  const next = "على قيراط قيراط، ثم قال: من يعمل لي من نصف النهار إلى صلاة العصر على قيراط قيراط؟ فعملت النصارى.";
  const joined = joinCutSentence(previous, next);
  assert.ok(joined);
  assert.equal(
    joined[0],
    "ثم قال: من يعمل لي إلى نصف النهار على قيراط قيراط؟ فعملت اليهود إلى نصف النهار على قيراط قيراط، ثم قال: من يعمل لي من نصف النهار إلى صلاة العصر على قيراط قيراط؟",
  );
  assert.equal(joined[1], "فعملت النصارى.");
  assert.deepEqual(words(`${joined[0]} ${joined[1]}`), words(`${previous.replace("...", "")} ${next}`));
});

test("extrait précédent fini par une vraie fin de phrase : rien n'est déplacé", () => {
  assert.equal(joinCutSentence("انتهت الجملة.", "جملة جديدة."), null);
});
