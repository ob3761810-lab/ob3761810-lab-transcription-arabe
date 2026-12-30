// Seul fichier qui parle à l'intelligence artificielle (Google Gemini, offre gratuite).
// Utilisé uniquement côté serveur : la clé GEMINI_API_KEY n'est jamais envoyée au navigateur.

// Version normale (meilleure qualité) et version légère (plus rapide, limite gratuite séparée).
// C'est l'utilisateur qui choisit la version : aucune bascule automatique de l'une à l'autre.
const MODEL = process.env.GEMINI_MODEL || "gemini-flash-latest";
const LITE_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-flash-lite-latest";

export type Version = "normale" | "legere";

export function toVersion(value: unknown): Version {
  return value === "legere" ? "legere" : "normale";
}

// Erreur levée quand la limite gratuite de Google est atteinte (trop de demandes d'un coup).
export class RateLimitError extends Error {}

// Erreur levée quand Google est momentanément surchargé ou indisponible.
export class BusyError extends Error {}

type GeminiPart = { text: string } | { inline_data: { mime_type: string; data: string } };

// `json` : demande à Google une réponse au format JSON (pour la relecture) ; un objet impose en plus
// la forme exacte de la réponse (schéma).
// `system` : consignes générales (prompt système), plus strictes que le texte de la demande.
async function callModel(
  model: string,
  parts: GeminiPart[],
  json: boolean | object = false,
  system?: string,
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY manquante dans les variables d'environnement");
  }

  const response = await fetch(
    // GEMINI_API_URL : seulement pour les tests (faux Gemini local). Par défaut, Google.
    `${process.env.GEMINI_API_URL || "https://generativelanguage.googleapis.com"}/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: 0,
          // Réponses longues possibles (plusieurs pages denses) : jamais coupées en route.
          maxOutputTokens: 32768,
          ...(json ? { responseMimeType: "application/json" } : {}),
          ...(typeof json === "object" ? { responseSchema: json } : {}),
        },
      }),
    },
  );

  if (response.status === 429) {
    throw new RateLimitError(await response.text());
  }
  if (response.status >= 500) {
    throw new BusyError(`Gemini a répondu ${response.status} : ${await response.text()}`);
  }
  if (!response.ok) {
    throw new Error(`Gemini a répondu ${response.status} : ${await response.text()}`);
  }

  const data = await response.json();
  const answer: { text?: string }[] = data.candidates?.[0]?.content?.parts ?? [];
  return answer
    .map((part) => part.text ?? "")
    .join("")
    .trim();
}

// Interroge la version choisie par l'utilisateur.
async function askGemini(
  parts: GeminiPart[],
  version: Version,
  json: boolean | object = false,
  system?: string,
): Promise<string> {
  return callModel(version === "legere" ? LITE_MODEL : MODEL, parts, json, system);
}

const TRANSCRIPTION_RULES = `Transcribe this audio recording exactly as spoken.
Rules:
- Write every word in the language it is spoken in (Arabic, French or English, possibly mixed). Never translate.
- Add full harakat (tashkil) to every Arabic word. Do not add anything to French or English words.
- Write continuous text, like a book: never break a line inside a sentence, even when the speaker pauses.
- Group the sentences into paragraphs: start a new paragraph (separated by one empty line) only when the idea changes, usually every 3 to 6 sentences.
- If you are not sure about the spelling or the harakat of an Arabic word (unclear audio, uncertain ending), wrap that single word in ⟦ and ⟧, for example ⟦كَلِمَةٌ⟧. Do this only for genuinely uncertain words, never for whole sentences.
- Output only the transcription: no title, no comment, no explanation.
- Never add a verse number, a hadith reference or a scholar's name that is not spoken in the audio.
- If there is no speech, output nothing.`;

// `audio` : un extrait au format WAV (quelques minutes au maximum).
export async function transcribeWithHarakat(audio: ArrayBuffer, version: Version): Promise<string> {
  return askGemini(
    [
      { inline_data: { mime_type: "audio/wav", data: Buffer.from(audio).toString("base64") } },
      { text: TRANSCRIPTION_RULES },
    ],
    version,
  );
}

// Lecture d'un PDF (texte ou scan), étape 1 : structure de chaque page, sans ajouter de harakat.
// `pdf` contient les pages `firstPage` à `lastPage` du document d'origine.
const STRUCTURE_SCHEMA = {
  type: "OBJECT",
  properties: {
    pages: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          page: { type: "INTEGER" },
          blocks: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                type: { type: "STRING", enum: ["titre", "paragraphe", "vers", "note"] },
                text: { type: "STRING" },
              },
              required: ["type", "text"],
            },
          },
        },
        required: ["page", "blocks"],
      },
    },
  },
  required: ["pages"],
};

export async function readPdfStructure(
  pdf: ArrayBuffer,
  version: Version,
  firstPage: number,
  lastPage: number,
): Promise<unknown> {
  const count = lastPage - firstPage + 1;
  const rules = `This PDF contains ${count} page(s) of an Arabic book (it may be a scan). Read every page and return its structure as JSON.
Rules:
- One item in "pages" per page of this PDF, in order; "page" is 1 for the first page of this PDF, then 2, and so on.
- NEVER SKIP ANY TEXT: every printed line of the page (except page numbers and decorations) must appear in exactly one block, in reading order (from the top of the page to the bottom).
- Block types:
  - "titre": a heading, chapter or section title. Field "text". If the heading is the basmala written in calligraphy, write it in plain letters: بسم الله الرحمن الرحيم.
  - "paragraphe": prose, for example the commentary that explains the poem. A whole paragraph of the original is ONE block, even if it has several sentences: join the line breaks inside the paragraph with spaces. Start a new block only where the original starts a new paragraph (a new indented line, often starting with « أي » or with a word of the poem between brackets). Field "text".
  - "vers": ONE printed line of the poem. A line of poetry is printed (often in bold) as two halves side by side on the SAME line, separated by a wide blank space. In "text", copy that printed line exactly as you read it (right half first, then left half) and write " *** " at the place of the wide blank space, for example: "أقسام لازم لديهم أربعة *** وتلك كلمي وحرفي معه". One block per printed line of poetry: two printed lines of poetry are always two separate blocks. Write each line of poetry only once. A line of poetry is never a "titre", even if it is bold. Verses of the Quran (between ﴿ ﴾, often printed in a decorated Quranic font) are NEVER poetry, even if they look short or centered: they are part of the "paragraphe" where they are printed, with their ﴿ ﴾.
  - "note": a footnote at the bottom of the page, below a short line. Field "text".
- Copy the text exactly as printed: same words, same spelling, same order. Keep the harakat that are printed, but do not add any. Never correct, translate, summarize or skip anything.
- Words stretched with a long line for justification (for example الأشـــــاء) are written normally, without the stretching line (الأشياء).
- Ignore page numbers, running headers and footers, decorative lines and ornaments.
- If a word is unreadable or you are not sure of it, wrap that single word in ⟦ and ⟧.
- Never add a verse number, a hadith reference or a scholar's name that is not printed.`;
  const answer = await askGemini(
    [
      { inline_data: { mime_type: "application/pdf", data: Buffer.from(pdf).toString("base64") } },
      { text: rules },
    ],
    version,
    STRUCTURE_SCHEMA,
  );
  return JSON.parse(answer.replace(/^```(?:json)?\s*|\s*```$/g, ""));
}

// Lecture d'un PDF, étape 2 : harakat ajoutées texte par texte. La réponse doit avoir exactement
// le même nombre de textes, dans le même ordre (vérifié ensuite par lib/document.ts).
export async function vocalizeList(texts: string[], version: Version): Promise<unknown> {
  const rules = `Add full harakat (tashkil) to each text of this JSON array, taken from an Arabic book (prose, headings and lines of poetry).
Answer with a JSON array of strings with EXACTLY ${texts.length} items, in the same order: item number i of the answer is item number i of the input with harakat.
Rules:
- Never merge, split, add or remove items.
- Keep every word exactly as written, in the same order. Never translate, summarize or correct the wording.
- Keep the harakat already written and add the missing ones, according to the grammar of the sentence (and the metre for poetry).
- Keep the ⟦ ⟧ marks. If you are not sure about the harakat of a word, wrap that single word in ⟦ and ⟧.
- Do not add anything to French or English words.
- Never add a verse number, a hadith reference or a scholar's name.

Texts:
${JSON.stringify(texts)}`;
  const answer = await askGemini([{ text: rules }], version, {
    type: "ARRAY",
    items: { type: "STRING" },
  });
  return JSON.parse(answer.replace(/^```(?:json)?\s*|\s*```$/g, ""));
}

// Texte collé par l'utilisateur : on ajoute les harakat sans rien changer d'autre.
// Les harakat déjà écrites par l'auteur sont gardées ; on complète seulement les manquantes.
export async function vocalizeText(text: string, version: Version): Promise<string> {
  const rules = `Add harakat (tashkil) to the following text.
Rules:
- Keep every word exactly as written, in the same order. Never translate, never summarize, never correct the wording.
- Keep every harakah already written in the text exactly as it is, and add only the missing harakat, so that every Arabic word is fully vocalized according to the grammar of the sentence.
- Keep the same line breaks as the original text.
- Do not add anything to French or English words.
- If you are not sure about the harakat of an Arabic word, wrap that single word in ⟦ and ⟧. Do this only for genuinely uncertain words.
- Output only the vocalized text: no title, no comment, no explanation.
- Never add a verse number, a hadith reference or a scholar's name that is not in the text.

Text:
`;
  return askGemini([{ text: rules + text }], version);
}

export const LANGUAGES = {
  fr: "French",
  en: "English",
  ar: "Arabic with full harakat",
} as const;

export type Language = keyof typeof LANGUAGES;

export async function translate(
  text: string,
  language: Language,
  version: Version,
): Promise<string> {
  return askGemini(
    [
    {
      text: `Translate the following text into ${LANGUAGES[language]}.
Rules:
- Keep one line of translation for each line of the original.
- Output only the translation: no title, no comment, no explanation.
- Never add a verse number, a hadith reference or a scholar's name that is not in the text.

${text}`,
      },
    ],
    version,
  );
}

// Un mot probablement faux repéré par la relecture, avec 1 à 4 corrections proposées.
export type Issue = { word: string; suggestions: string[]; reason: string };

const CHECK_RULES = `You are proofreading a transcription of a religious lesson. Arabic words carry full harakat.
Find Arabic words that are probably wrong: spelling mistakes (for example ta marbuta ة written as ha ه,
wrong hamza), harakat that contradict the grammar (i'rab), and agreement mistakes (for example a singular
pronoun referring to a plural). Use the context of the sentence.
Words written between ⟦ and ⟧ were already flagged as uncertain: always include each of them in the list.
Answer with a JSON array, at most 60 items, each item being:
{"word": the word copied exactly as it appears in the text, with its harakat, without ⟦ ⟧,
 "suggestions": an array of 1 to 4 possible corrected words with full harakat, the most likely first,
 "reason": a very short explanation in French}
List only words that are really probably wrong, plus the flagged ones. If everything is correct, answer [].
Never add a verse number, a hadith reference or a scholar's name.

Text:
`;

// Relit le texte et renvoie les mots probablement faux, avec une correction proposée.
export async function checkText(text: string, version: Version): Promise<Issue[]> {
  const answer = await askGemini([{ text: CHECK_RULES + text }], version, true);
  const cleaned = answer.replace(/^```(?:json)?\s*|\s*```$/g, "");
  const parsed: unknown = JSON.parse(cleaned);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(
      (item): item is Issue =>
        typeof item?.word === "string" &&
        item.word.trim() !== "" &&
        Array.isArray(item.suggestions) &&
        typeof item.reason === "string",
    )
    .map((item) => ({
      word: item.word.replace(/[⟦⟧]/g, "").trim(),
      suggestions: [
        ...new Set(
          item.suggestions
            .filter((word): word is string => typeof word === "string" && word.trim() !== "")
            .map((word) => word.trim()),
        ),
      ].slice(0, 4),
      reason: item.reason,
    }));
}

const SUGGEST_RULES = `A word in this transcription of a religious lesson may be wrong (misheard, misspelled or with wrong harakat).
Propose what the speaker most probably said, using the sentence around it.
Answer with a JSON object:
{"suggestions": an array of 1 to 4 possible words with full harakat (Arabic) or correct spelling (French, English), the most likely first; include the word itself with corrected harakat if it is probably right,
 "reason": a very short explanation in French}
Never add a verse number, a hadith reference or a scholar's name.
`;

// Propose des corrections pour un mot choisi par l'utilisateur, d'après la phrase autour.
export async function suggestWord(word: string, context: string, version: Version): Promise<Issue> {
  const prompt = `${SUGGEST_RULES}\nSentence: ${context}\nWord: ${word}`;
  const answer = await askGemini([{ text: prompt }], version, true);
  const parsed: unknown = JSON.parse(answer.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  const data = (parsed ?? {}) as { suggestions?: unknown; reason?: unknown };
  const suggestions = Array.isArray(data.suggestions)
    ? data.suggestions
        .filter((choice): choice is string => typeof choice === "string" && choice.trim() !== "")
        .map((choice) => choice.trim())
    : [];
  return {
    word,
    suggestions: [...new Set(suggestions)].slice(0, 4),
    reason: typeof data.reason === "string" ? data.reason : "",
  };
}

// Mise en forme de sous-titres nettoyés. Le code vérifie ensuite que les mots n'ont pas changé
// (lib/subtitles.ts) : si l'IA a reformulé, sa réponse est refusée.
const FORMAT_RULES = `You format the transcript of a lecture or a course (subtitles), in Arabic, French or English, possibly mixed.
The words belong to the speaker. Your job is only to make the text readable, never to change what was said.

You may ONLY do these four things:
1. Delete hesitation sounds and filler noises: euh, heu, hum, hmm, bah, ben (only when it is a filler), uh, um, ممم, إيه, آه, امم.
   Delete involuntary immediate repetitions of the same word or words: "le le" becomes "le", "في في" becomes "في".
2. Add punctuation and capital letters at the start of sentences. Use Arabic punctuation (، ؛ ؟) in Arabic sentences.
3. Split the text into logical paragraphs, separated by one empty line.
4. Only when the topic clearly changes, insert a short heading on its own line starting with "## ", in the language of the following paragraph, made of words taken from that paragraph. Headings must be rare.

ABSOLUTE RULES (never break them):
- Keep every other word exactly as written, in the same order, in the same language and the same spelling.
- Never rephrase, summarize, shorten, translate, complete, explain or correct the content, the grammar, the spelling or the vocabulary, even if the speaker makes a mistake or a sentence is unfinished.
- Never delete a word that carries meaning, even if it looks like a verbal tic: يعني، طيب، إذن، bon, alors, donc, voilà, en fait, quand ils font partie de la phrase. When in doubt, keep the word.
- The text may start or end in the middle of a sentence: leave it as it is.
- Do not add or remove harakat. Do not add verse numbers, hadith references, scholar names, notes or comments.
- Output only the formatted text.`;

export async function formatSubtitles(text: string, version: Version): Promise<string> {
  return askGemini([{ text: `Transcript to format:\n${text}` }], version, false, FORMAT_RULES);
}
