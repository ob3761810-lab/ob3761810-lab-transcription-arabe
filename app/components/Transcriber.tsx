"use client";

// Toute l'application : choisir un fichier, obtenir le texte avec les harakat,
// le traduire, puis le télécharger en PDF.

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CHUNK_SECONDS, splitIntoWavChunks } from "@/lib/audio";
import { alignVocalized } from "@/lib/document";
import {
  countPdfPages,
  isPdf,
  PageTooLargeError,
  splitPdf,
  type PageRange,
} from "@/lib/pdf";
import History from "@/app/components/History";
import {
  findSpeech,
  wavSamples,
  wordAt,
  wordStart,
  wordWeight,
  type Anchor,
  type Speech,
} from "@/lib/karaoke";
import {
  askPersistentStorage,
  clearEntries,
  deleteEntry,
  exportFile,
  importEntries,
  listEntries,
  newId,
  readExport,
  saveEntry,
  type HistoryEntry,
} from "@/lib/history";
import {
  blocksToText,
  buildParagraphs,
  checkWords,
  joinCues,
  parseSubtitles,
  readFormatted,
  splitChunks,
  type Block,
  type Stamps,
  type TimedWord,
} from "@/lib/subtitles";
import type { Issue, Version } from "@/lib/gemini";
import {
  countDoubts,
  fixMark,
  formatTime,
  isArabic,
  joinCutSentence,
  countWordUnits,
  parseClock,
  markAt,
  markWord,
  removeFixedMarks,
  removeHarakat,
  removeMarks,
  removeMark,
  removeRange,
  replaceRange,
  splitMarks,
  splitWords,
  lineStyle,
  plainLines,
  splitVerse,
  toEditable,
  fromEditable,
  splitText,
  quranBrackets,
  toggleQuran,
} from "@/lib/text";

type Status =
  | { step: "idle" }
  | { step: "preparing" }
  | { step: "transcribing"; part: number; total: number; waiting: Wait }
  | { step: "done" }
  | { step: "stopped"; done: number; total: number }
  | { step: "error"; message: string; canResume: boolean };

// Pourquoi la page attend avant un nouvel essai (rien = elle n'attend pas).
type Wait = "limite" | "surcharge" | null;

const TRANSLATIONS = [
  { code: "fr", label: "Français" },
  { code: "en", label: "Anglais" },
  { code: "ar", label: "Arabe" },
] as const;

const RETRY_SECONDS = 30;
const MAX_RETRIES = 4;

// Mot en cours de correction : un mot marqué (rouge ou vert, numéro n dans la partie)
// ou un mot ordinaire choisi par l'utilisateur (position dans le texte de la partie).
type Editing = {
  part: number;
  target: { n: number } | { start: number; end: number };
  value: string;
};

// Bilan du nettoyage des sous-titres.
type SubReport = {
  duplicates: number; // mots répétés par les sous-titres automatiques, retirés
  before: number; // mots avant la mise en forme
  after: number; // mots après
  fillers: number; // hésitations retirées
  repetitions: number; // répétitions collées retirées
  removed: number; // autres mots d'écart (petite tolérance)
  refused: number; // morceaux refusés à l'IA (mots modifiés) : gardés sans mise en forme
  harakatFailed: number; // morceaux restés sans harakat
};

// Lit un fichier de sous-titres : Word (.docx), ou texte en UTF-8 (à défaut, l'ancien encodage
// arabe de Windows). L'ancien format Word (.doc) n'est pas lu : la page demande un .docx.
async function readTextFile(file: File): Promise<string> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".doc")) throw new Error("doc");
  if (name.endsWith(".docx")) {
    // La lecture Word n'est chargée qu'à ce moment-là, pour garder la page légère.
    const { readDocx } = await import("@/lib/docx");
    return readDocx(file);
  }
  const buffer = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("windows-1256").decode(buffer);
  }
}

const wait = (seconds: number) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000));

// Phrase en français contenant des mots arabes : chaque passage arabe est isolé
// pour s'afficher dans le bon ordre.
function MixedText({ text }: { text: string }) {
  return (
    <>
      {text
        .split(
          /([\u0600-\u06FF][\u0600-\u06FF\s]*[\u0600-\u06FF]|[\u0600-\u06FF])/,
        )
        .map((piece, index) =>
          index % 2 === 1 ? (
            <bdi key={index} dir="rtl" className="font-arabic">
              {piece}
            </bdi>
          ) : (
            piece
          ),
        )}
    </>
  );
}

// Passage coranique par défaut (traduction, aperçu) : texte officiel suivi de sa référence.
function DefaultQuran({
  text,
  on,
  reference,
}: {
  text: string;
  on: boolean;
  reference: string;
}) {
  if (!on) return text;
  return (
    <>
      {quranBrackets(text, reference)}{" "}
      <bdi dir="ltr" className="font-sans text-sm text-gold-700">
        ({reference})
      </bdi>
    </>
  );
}

// Affiche un texte ligne par ligne. `show` transforme le texte affiché (par exemple sans harakat).
// Les mots marqués (à vérifier ou corrigés) sont dessinés par `renderMark`, qui reçoit leur numéro
// dans le texte (0, 1, 2…), le mot et son type. Les passages coraniques sont dessinés par
// `renderQuran`, avec leur propre numéro. Les autres mots, par `renderWord` s'il est donné,
// avec leur position dans le texte d'origine.
function Lines({
  text,
  show = (value) => value,
  renderMark = (_, word, kind) =>
    kind === "doubt" ? <span className="text-red-600">{word}</span> : word,
  renderQuran = (_, passage) => <DefaultQuran {...passage} />,
  renderWord,
  spacious = false,
}: {
  text: string;
  spacious?: boolean; // paragraphes plus aérés (sous-titres)
  show?: (value: string) => string;
  renderMark?: (
    n: number,
    word: string,
    kind: "doubt" | "fixed",
  ) => React.ReactNode;
  renderQuran?: (
    n: number,
    passage: { text: string; on: boolean; reference: string },
  ) => React.ReactNode;
  renderWord?: (start: number, end: number, word: string) => React.ReactNode;
}) {
  let markNumber = 0;
  let quranNumber = 0;
  // Chaque ligne avec sa position dans le texte, pour retrouver le mot cliqué.
  const lines: { line: string; start: number }[] = [];
  for (let start = 0; start <= text.length;) {
    const end = text.indexOf("\n", start);
    const line = end === -1 ? text.slice(start) : text.slice(start, end);
    if (line.trim() !== "") lines.push({ line, start });
    if (end === -1) break;
    start = end + 1;
  }
  return (
    <div className={spacious ? "space-y-5" : "space-y-2"}>
      {lines.map(({ line, start }, index) => {
        // Genre de la ligne : titre (« ## »), vers (« @@ sadr ‖ ʿajuz »), note (« ^^ »),
        // repère de page (« — Page 3 — ») ou paragraphe (avec repère de temps « [4:05] »).
        const { kind, stamp, skip } = lineStyle(line);
        const body = line.slice(skip);
        // Morceau de texte avec ses mots marqués, versets et mots cliquables.
        // `offset` : position du morceau dans le texte d'origine (pour retrouver le mot cliqué).
        const inline = (piece: string, offset: number) =>
          splitMarks(piece).map((segment, i) => {
            if (segment.kind === "quran") {
              return (
                <span key={i}>
                  {renderQuran(quranNumber++, {
                    ...segment,
                    text: show(segment.text),
                  })}
                </span>
              );
            }
            if (segment.kind !== "normal") {
              return (
                <span key={i}>
                  {renderMark(markNumber++, show(segment.text), segment.kind)}
                </span>
              );
            }
            if (!renderWord)
              return <Fragment key={i}>{show(segment.text)}</Fragment>;
            return (
              <Fragment key={i}>
                {splitWords(segment.text).map((word) => {
                  const wordStart = offset + segment.start + word.start;
                  return word.word ? (
                    <Fragment key={word.start}>
                      {renderWord(
                        wordStart,
                        wordStart + word.text.length,
                        show(word.text),
                      )}
                    </Fragment>
                  ) : (
                    show(word.text)
                  );
                })}
              </Fragment>
            );
          });
        const arabic = isArabic(body);
        if (kind === "page") {
          return (
            <p
              key={index}
              className="pt-2 text-center font-sans text-xs tracking-widest text-stone-400"
            >
              {body.trim()}
            </p>
          );
        }
        if (kind === "verse") {
          // Vers : sadr à droite, ʿajuz à gauche, en gras.
          // Les vers qui se suivent restent serrés : le poème se lit d'un bloc.
          const { sadr, ajuz, ajuzStart } = splitVerse(body);
          const nextIsVerse = lines[index + 1]?.line.startsWith("@@ ");
          return (
            <div
              key={index}
              dir="rtl"
              className={`verse font-arabic mx-auto grid max-w-2xl grid-cols-2 gap-x-16 border-r-4 border-gold-400 bg-gold-100/50 px-6 text-2xl leading-[2.2] font-bold ${nextIsVerse ? "mb-0!" : "rounded-bl-lg pb-2"} ${lines[index - 1]?.line.startsWith("@@ ") ? "" : "rounded-tl-lg pt-2"}`}
            >
              {/* Sadr à droite, ʿajuz à gauche, chacun centré dans sa colonne. */}
              <p className="text-center">{inline(sadr, start + skip)}</p>
              <p className="text-center">
                {inline(ajuz, start + skip + ajuzStart)}
              </p>
            </div>
          );
        }
        const content = inline(body, start + skip);
        if (kind === "heading") {
          return (
            <h3
              key={index}
              dir={arabic ? "rtl" : "ltr"}
              className={`pt-3 text-center font-semibold text-brand-800 ${arabic ? "font-arabic text-2xl" : "text-xl"}`}
            >
              {content}
            </h3>
          );
        }
        if (kind === "note") {
          return (
            <p
              key={index}
              dir={arabic ? "rtl" : "ltr"}
              className={`border-t border-stone-200 pt-2 text-stone-600 ${arabic ? "font-arabic text-lg leading-loose" : "text-sm"}`}
            >
              {content}
            </p>
          );
        }
        const label = stamp && (
          <span
            dir="ltr"
            className="mx-1 inline-block rounded bg-stone-100 px-1.5 py-0.5 align-middle font-sans text-xs text-stone-600"
          >
            {stamp}
          </span>
        );
        return arabic ? (
          <p
            key={index}
            dir="rtl"
            className="font-arabic text-2xl leading-[2.2]"
          >
            {label}
            {content}
          </p>
        ) : (
          <p key={index} dir="ltr" className="text-lg leading-loose">
            {label}
            {content}
          </p>
        );
      })}
    </div>
  );
}

// ---------- Karaoké ----------

// Mots d'une partie affichée, dans l'ordre de lecture, avec leur poids (longueur).
// Chaque mot cliquable porte `data-k` ; un verset remplacé compte comme un seul bloc (`data-k="q"`).
function karaokeWords(container: Element): {
  elements: Element[];
  weights: number[];
} {
  const elements = [...container.querySelectorAll("[data-k]")];
  return {
    elements,
    weights: elements.map((element) =>
      wordWeight(
        element.textContent ?? "",
        element.getAttribute("data-k") === "q",
      ),
    ),
  };
}

// Mots dits pendant l'extrait audio `chunk`. À l'écran, la fin d'une phrase coupée (ou d'un verset)
// est recollée à la partie précédente : les `carries[k]` derniers mots de la partie k ont été dits
// pendant l'extrait k + 1. Les mots d'un extrait sont donc : la fin « recollée » de la partie
// précédente, puis la partie elle-même sans sa propre fin recollée.
function chunkWords(
  chunk: number,
  carries: number[],
): { elements: Element[]; weights: number[] } {
  const partWords = (part: number) => {
    const container = document.querySelector(`#document [data-part="${part}"]`);
    return container ? karaokeWords(container) : { elements: [], weights: [] };
  };
  const before = partWords(chunk - 1);
  const own = partWords(chunk);
  const carriedIn =
    chunk > 0 ? Math.min(carries[chunk - 1] ?? 0, before.elements.length) : 0;
  const carriedOut = Math.min(carries[chunk] ?? 0, own.elements.length);
  const from = before.elements.length - carriedIn;
  const to = own.elements.length - carriedOut;
  return {
    elements: [...before.elements.slice(from), ...own.elements.slice(0, to)],
    weights: [...before.weights.slice(from), ...own.weights.slice(0, to)],
  };
}

type SpeechCache = {
  ready: Map<number, Speech>;
  loading: Map<number, Promise<Speech>>;
};

// Moments de parole d'un extrait, calculés une seule fois (dans le navigateur, sans IA).
function requestSpeech(
  cache: SpeechCache,
  part: number,
  blob: Blob,
): Promise<Speech> {
  const known = cache.ready.get(part);
  if (known) return Promise.resolve(known);
  let pending = cache.loading.get(part);
  if (!pending) {
    pending = blob
      .arrayBuffer()
      .then((buffer) => {
        const { samples, sampleRate } = wavSamples(buffer);
        return findSpeech(samples, sampleRate);
      })
      .catch((): Speech => ({
        duration: CHUNK_SECONDS,
        intervals: [[0, CHUNK_SECONDS]],
      }))
      .then((speech) => {
        cache.ready.set(part, speech);
        return speech;
      });
    cache.loading.set(part, pending);
  }
  return pending;
}

// Nom proposé pour un nouveau texte de l'historique (modifiable ensuite) : nom du fichier avec
// la partie ou les pages traitées, titre des sous-titres, ou début d'un texte collé.
function defaultName(
  kind: HistoryEntry["kind"],
  fileName: string,
  info: { title: string; parts: string[]; label: string },
): string {
  const base = fileName.replace(/\.[^.]+$/, "");
  if (kind === "soustitres") return info.title.trim() || base || "Sous-titres";
  if (kind === "texte") {
    const words = removeMarks(info.parts.join(" "))
      .replace(/[#@^‖—]/g, " ")
      .trim()
      .split(/\s+/);
    const start = words.slice(0, 7).join(" ");
    return start ? (words.length > 7 ? `${start}…` : start) : "Texte collé";
  }
  return `${base}${info.label}`;
}

export default function Transcriber({ ready }: { ready: boolean }) {
  const [file, setFile] = useState<File | null>(null);
  // Audio ou vidéo : tout transcrire, ou seulement une partie (de … à …, heures tapées ou prises
  // sur le lecteur). `mediaDuration` : durée du fichier, connue quand le lecteur l'a chargé.
  const [wholeFile, setWholeFile] = useState(true);
  const [rangeFrom, setRangeFrom] = useState("");
  const [rangeTo, setRangeTo] = useState("");
  const [mediaDuration, setMediaDuration] = useState<number | null>(null);
  // Partie réellement transcrite (null : tout le fichier) : minutage, titre du PDF et du Word.
  const [transcribedRange, setTranscribedRange] = useState<{
    start: number;
    end: number;
  } | null>(null);
  // PDF : tout le document, ou seulement certaines pages (de la page … à la page …).
  // `pdfPageCount` : nombre de pages, connu une fois le PDF lu dans le navigateur.
  const [wholePdf, setWholePdf] = useState(true);
  const [pageFrom, setPageFrom] = useState("");
  const [pageTo, setPageTo] = useState("");
  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null);
  // Pages réellement vocalisées (null : tout le document), pour le titre du PDF et du Word.
  const [vocalizedPages, setVocalizedPages] = useState<PageRange | null>(null);
  // Source : un fichier (audio, vidéo, PDF), un texte arabe collé, ou des sous-titres à nettoyer.
  const [source, setSource] = useState<"fichier" | "texte" | "soustitres">(
    "fichier",
  );
  const [pastedText, setPastedText] = useState("");
  // Sous-titres : fichier (.srt, .vtt, .txt) ou texte collé, et options choisies.
  const [subFile, setSubFile] = useState<File | null>(null);
  const [subText, setSubText] = useState("");
  const [aiFormat, setAiFormat] = useState(true);
  const [subHarakat, setSubHarakat] = useState(false);
  const [stamps, setStamps] = useState<Stamps>("5min");
  // Titre du document (sous-titres), modifiable, repris dans le PDF et le Word.
  const [title, setTitle] = useState("");
  // Bilan du nettoyage : contrôle des mots, passages refusés à l'IA, harakat non ajoutées.
  const [subReport, setSubReport] = useState<SubReport | null>(null);
  // PDF : nombre de textes laissés sans harakat (l'IA avait changé des mots).
  const [unvocalized, setUnvocalized] = useState(0);
  // Texte en cours de modification libre (null : aperçu normal).
  const [freeEdit, setFreeEdit] = useState<string | null>(null);
  // Morceaux de sous-titres (environ 1 500 mots) et prochain repère des 5 minutes.
  const subChunks = useRef<TimedWord[][]>([]);
  const stampNext = useRef(0);
  // Travail en cours, pour le bouton « Reprendre » : fichier audio/vidéo/PDF/texte, ou sous-titres.
  const job = useRef<"media" | "subtitles">("media");
  const [status, setStatus] = useState<Status>({ step: "idle" });
  // Onglet qui a produit le texte affiché (null : aucun). Le texte et les messages de progression
  // ne s'affichent que dans cet onglet : les autres onglets restent vides.
  const [resultSource, setResultSource] = useState<
    "fichier" | "texte" | "soustitres" | null
  >(null);
  // Texte affiché : sa nature et son fichier d'origine, notés au lancement (ou à la réouverture
  // depuis l'historique). L'affichage et les téléchargements s'en servent, et non du fichier
  // choisi en ce moment (qui peut avoir changé, ou ne plus exister pour un texte rouvert).
  // `playable` : le lecteur audio/vidéo correspond à ce texte (minutage cliquable).
  const [resultInfo, setResultInfo] = useState<{
    kind: HistoryEntry["kind"];
    fileName: string;
    playable: boolean;
  } | null>(null);
  // Historique (dans ce navigateur) : écran ouvert, liste, disponibilité, message.
  const [showHistory, setShowHistory] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);
  const [historyAvailable, setHistoryAvailable] = useState(true);
  const [historyMessage, setHistoryMessage] = useState("");
  // Texte de l'historique correspondant au texte affiché (mis à jour à chaque correction).
  const historyEntry = useRef<{
    id: string;
    name: string;
    createdAt: number;
    autoName: boolean;
  } | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const lastSaved = useRef("");
  // Bouton « Arrêter » : demande d'arrêt, et coupure des envois en cours vers le serveur.
  const stopRequested = useRef(false);
  const aborter = useRef<AbortController | null>(null);
  // Texte de chaque partie de 2 minutes (la partie n commence à n × 2 minutes).
  const [parts, setParts] = useState<string[]>([]);
  // Pour chaque partie : vrai si elle a été transcrite par le modèle de secours (plus léger).
  const [liteParts, setLiteParts] = useState<boolean[]>([]);
  const [translation, setTranslation] = useState<{
    label: string;
    text: string;
  } | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translationError, setTranslationError] = useState("");
  // Choix d'affichage : avec ou sans harakat (le PDF suit ce choix).
  const [withHarakat, setWithHarakat] = useState(true);
  // Version choisie par l'utilisateur. La copie dans `versionRef` permet à une transcription
  // déjà en cours d'utiliser la nouvelle version dès le prochain envoi.
  const [version, setVersion] = useState<Version>("normale");
  const versionRef = useRef<Version>("normale");
  function chooseVersion(choice: Version) {
    setVersion(choice);
    versionRef.current = choice;
  }
  const shown = (text: string) => (withHarakat ? text : removeHarakat(text));
  const [wordError, setWordError] = useState("");
  // PDF fabriqué par le serveur : en cours, ou message d'erreur.
  const [pdfState, setPdfState] = useState<{
    step: "idle" | "making" | "error";
  }>({
    step: "idle",
  });
  // Relecture : corrections proposées pour chaque mot repéré, et état de la relecture.
  const [suggestions, setSuggestions] = useState<Record<string, Issue>>({});
  // `found` : nombre de mots signalés par la relecture.
  const [check, setCheck] = useState<{
    step: "idle" | "checking" | "done" | "error";
    message?: string;
    found?: number;
  }>({ step: "idle" });
  // Mot douteux en cours de correction : partie, numéro du mot dans la partie, texte saisi.
  const [editing, setEditing] = useState<Editing | null>(null);
  // Dernier mot supprimé, avec le texte d'avant, pour le bouton « Rétablir ».
  const [deleted, setDeleted] = useState<{
    word: string;
    parts: string[];
  } | null>(null);
  // Demande de propositions à l'IA pour le mot en cours de correction.
  const [suggesting, setSuggesting] = useState<
    { step: "idle" } | { step: "loading" } | { step: "error"; message: string }
  >({ step: "idle" });
  // Passage coranique dont la fenêtre (référence, annuler) est ouverte.
  const [openQuran, setOpenQuran] = useState<{
    part: number;
    n: number;
  } | null>(null);
  // Extraits du fichier et numéro du prochain extrait à transcrire (pour « Reprendre »).
  const chunks = useRef<Blob[]>([]);
  // Pour un PDF : pages contenues dans chaque extrait (null pour un audio ou une vidéo).
  const pageRanges = useRef<{ first: number; last: number }[] | null>(null);
  // Titre de chaque partie : minutage (« 2:00 ») ou pages (« Pages 4 à 6 »).
  const [sectionLabels, setSectionLabels] = useState<string[]>([]);
  const nextPart = useRef(0);
  // Karaoké : pendant l'écoute, le mot prononcé est surligné (heure de chaque mot estimée).
  const [karaoke, setKaraoke] = useState(true);
  const speech = useRef<SpeechCache>({ ready: new Map(), loading: new Map() });
  const highlighted = useRef<Element | null>(null);
  // Mot en cours de correction : partie affichée, extrait audio où il est dit, rang dans cet
  // extrait, poids des mots de l'extrait, et position du lecteur au moment du clic.
  const editingWord = useRef<{
    part: number;
    chunk: number;
    index: number;
    weights: number[];
    offset: number | null;
  } | null>(null);
  // Fin de phrase recollée : nombre de mots de la partie k dits pendant l'extrait k + 1.
  const carries = useRef<number[]>([]);
  // Recalages donnés par l'utilisateur (« ce mot est dit maintenant »), par extrait.
  const anchors = useRef<Map<number, Anchor[]>>(new Map());
  // Lecteur audio ou vidéo, pour y aller au minutage cliqué.
  const player = useRef<HTMLMediaElement | null>(null);
  // Position de lecture gardée quand le lecteur change de place (sous la zone de dépôt → à droite).
  const playback = useRef<{ time: number; playing: boolean } | null>(null);
  // Branche le lecteur : s'il vient de changer de place, il reprend au même moment.
  const attachPlayer = useCallback((element: HTMLMediaElement | null) => {
    if (element) {
      player.current = element;
      const saved = playback.current;
      if (saved) {
        element.currentTime = saved.time;
        if (saved.playing) element.play().catch(() => {});
        playback.current = null;
      }
    } else if (player.current) {
      playback.current = {
        time: player.current.currentTime,
        playing: !player.current.paused,
      };
      player.current = null;
    }
  }, []);

  // Texte affiché seulement dans l'onglet qui l'a produit.
  const transcript =
    resultSource === source
      ? parts.filter((text) => text.trim() !== "").join("\n")
      : "";
  const hasQuran = parts.some((text) => text.includes("⟪on|"));
  const doubtCount = countDoubts(transcript);

  const busy = status.step === "preparing" || status.step === "transcribing";

  // Adresse locale du fichier choisi, pour l'écouter ou le regarder dans la page.
  // Le fichier reste sur l'appareil : rien n'est envoyé.
  const mediaUrl = useMemo(
    () => (file ? URL.createObjectURL(file) : null),
    [file],
  );
  useEffect(() => {
    return () => {
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    };
  }, [mediaUrl]);
  const isVideo = file?.type.startsWith("video/") ?? false;
  const textMode = source === "texte";
  const subMode = source === "soustitres";
  const pdfMode = source === "fichier" && file !== null && isPdf(file);
  // PDF, texte collé ou sous-titres : pas de transcription audio.
  const vocalizeOnly = pdfMode || textMode || subMode;
  const showPlayer = mediaUrl !== null && !vocalizeOnly;
  // Partie choisie, vérifiée : heures lisibles, début avant la fin, dans la durée du fichier.
  const selection = (() => {
    if (wholeFile) return { range: null, error: "" };
    const start = rangeFrom.trim() ? parseClock(rangeFrom) : 0;
    const typedEnd = rangeTo.trim() ? parseClock(rangeTo) : mediaDuration;
    if (start === null)
      return {
        range: null,
        error: "Heure de début non reconnue (exemple : 12:30).",
      };
    if (rangeTo.trim() && typedEnd === null) {
      return {
        range: null,
        error: "Heure de fin non reconnue (exemple : 25:00).",
      };
    }
    if (typedEnd === null)
      return {
        range: null,
        error: "Indiquez l'heure de fin (exemple : 25:00).",
      };
    if (mediaDuration !== null && start >= mediaDuration) {
      return {
        range: null,
        error: `Le début dépasse la durée du fichier (${formatTime(mediaDuration)}).`,
      };
    }
    const end =
      mediaDuration !== null ? Math.min(typedEnd, mediaDuration) : typedEnd;
    if (end <= start)
      return { range: null, error: "La fin doit être après le début." };
    return { range: { start, end }, error: "" };
  })();
  // Nature du texte affiché (et non du fichier choisi en ce moment) : titres et téléchargements.
  const resultIsPdf = resultInfo?.kind === "pdf";
  const resultVocalizeOnly = resultInfo
    ? resultInfo.kind !== "media"
    : vocalizeOnly;
  const resultFileName =
    resultInfo?.fileName ?? (file ? file.name : "Texte collé");
  // Nombre de pages du PDF choisi (lu dans le navigateur, rien n'est envoyé).
  useEffect(() => {
    if (!pdfMode || !file) return;
    let cancelled = false;
    countPdfPages(file)
      .then((count) => {
        if (!cancelled) setPdfPageCount(count);
      })
      .catch(() => {
        if (!cancelled) setPdfPageCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pdfMode, file]);
  // Pages choisies, vérifiées : nombres entiers, début avant la fin, dans le document.
  // « À » vide : une seule page (celle de « De »).
  const pageSelection = (() => {
    if (wholePdf) return { range: null, error: "" };
    const readPage = (value: string) =>
      /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
    if (!pageFrom.trim())
      return {
        range: null,
        error: "Indiquez la première page (exemple : 12).",
      };
    const first = readPage(pageFrom);
    if (first === null || first < 1) {
      return {
        range: null,
        error: "Numéro de page non reconnu (exemple : 12).",
      };
    }
    const last = pageTo.trim() ? readPage(pageTo) : first;
    if (last === null || last < 1) {
      return {
        range: null,
        error: "Numéro de page non reconnu (exemple : 15).",
      };
    }
    if (pdfPageCount !== null && first > pdfPageCount) {
      return { range: null, error: `Ce PDF n'a que ${pdfPageCount} page(s).` };
    }
    if (last < first)
      return {
        range: null,
        error: "La dernière page doit être après la première.",
      };
    return {
      range: { first, last: Math.min(last, pdfPageCount ?? last) },
      error: "",
    };
  })();
  const pagesLabel = vocalizedPages
    ? vocalizedPages.first === vocalizedPages.last
      ? ` (page ${vocalizedPages.first})`
      : ` (pages ${vocalizedPages.first} à ${vocalizedPages.last})`
    : "";
  const rangeLabel = transcribedRange
    ? ` (${formatTime(transcribedRange.start)} – ${formatTime(transcribedRange.end)})`
    : "";
  const canStart = subMode
    ? subFile !== null || subText.trim() !== ""
    : textMode
      ? pastedText.trim() !== ""
      : file !== null &&
        (pdfMode
          ? wholePdf || pageSelection.range !== null
          : vocalizeOnly || wholeFile || selection.range !== null);
  // Deux colonnes (texte à gauche, lecteur à droite) seulement quand il y a du texte à afficher.
  const sideBySide = showPlayer && transcript !== "";

  // Enregistrement automatique : à la fin du travail (ou à son arrêt), puis à chaque correction,
  // suppression de mot, verset annulé, traduction ou changement de titre.
  useEffect(() => {
    const finished =
      status.step === "done" ||
      status.step === "stopped" ||
      status.step === "error";
    if (!finished || !resultInfo || !resultSource) return;
    if (!parts.some((text) => text.trim() !== "")) return;
    const content = {
      source: resultSource,
      kind: resultInfo.kind,
      fileName: resultInfo.fileName,
      complete: status.step === "done",
      parts,
      sectionLabels,
      liteParts,
      suggestions,
      checkFound: check.step === "done" ? (check.found ?? 0) : null,
      title,
      transcribedRange,
      vocalizedPages,
      subReport,
      unvocalized,
      translation,
    };
    const serialized = JSON.stringify(content);
    if (serialized === lastSaved.current) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      const proposed = defaultName(resultInfo.kind, resultInfo.fileName, {
        title,
        parts,
        label: resultInfo.kind === "pdf" ? pagesLabel : rangeLabel,
      });
      if (!historyEntry.current) {
        historyEntry.current = {
          id: newId(),
          name: proposed,
          createdAt: now,
          autoName: true,
        };
        setHistoryId(historyEntry.current.id);
        askPersistentStorage();
      } else if (historyEntry.current.autoName) {
        // Nom automatique : il suit le texte (mot supprimé, titre changé) jusqu'à un renommage.
        historyEntry.current.name = proposed;
      }
      const { id, name, createdAt, autoName } = historyEntry.current;
      saveEntry({ id, name, autoName, createdAt, updatedAt: now, ...content })
        .then(() => {
          lastSaved.current = serialized;
          setHistoryAvailable(true);
        })
        .catch((error) => {
          console.error(error);
          setHistoryAvailable(false);
        });
    }, 700);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- libellés tirés des plages ci-dessous
  }, [
    status.step,
    resultInfo,
    resultSource,
    parts,
    sectionLabels,
    liteParts,
    suggestions,
    check,
    title,
    transcribedRange,
    vocalizedPages,
    subReport,
    unvocalized,
    translation,
  ]);

  // Karaoké : toutes les 120 ms, le mot correspondant à la position du lecteur est surligné.
  // En lecture, la page défile pour garder ce mot visible.
  const karaokeActive =
    karaoke && showPlayer && resultInfo?.playable === true && transcript !== "";
  useEffect(() => {
    const show = (element: Element | null, follow: boolean) => {
      if (highlighted.current !== element) {
        highlighted.current?.classList.remove("karaoke-word");
        highlighted.current = element;
      }
      if (!element) return;
      element.classList.add("karaoke-word");
      if (follow) {
        const box = element.getBoundingClientRect();
        if (box.top < 90 || box.bottom > window.innerHeight - 40) {
          element.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      }
    };
    if (!karaokeActive) {
      show(null, false);
      return;
    }
    // Pauses de tous les extraits calculées d'avance : pas d'attente en passant d'un extrait à l'autre.
    chunks.current.forEach((blob, part) =>
      requestSpeech(speech.current, part, blob),
    );
    let lastTime = -1;
    const timer = setInterval(() => {
      const media = player.current;
      if (!media) return;
      const offset = media.currentTime - (transcribedRange?.start ?? 0);
      if (offset === lastTime && highlighted.current?.isConnected) return;
      lastTime = offset;
      const chunk = Math.floor(offset / CHUNK_SECONDS);
      const blob = chunks.current[chunk];
      if (offset < 0 || !blob) {
        show(null, false);
        return;
      }
      const known = speech.current.ready.get(chunk);
      if (!known) {
        requestSpeech(speech.current, chunk, blob);
        return;
      }
      const { elements, weights } = chunkWords(chunk, carries.current);
      const index = wordAt(
        weights,
        known,
        offset - chunk * CHUNK_SECONDS,
        anchors.current.get(chunk),
      );
      show(index >= 0 ? elements[index] : null, !media.paused);
    }, 120);
    return () => {
      clearInterval(timer);
      show(null, false);
    };
  }, [karaokeActive, transcribedRange]);

  if (!ready) {
    return (
      <p className="mt-8 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800">
        L&apos;application n&apos;est pas encore activée : la clé Google Gemini
        n&apos;a pas été ajoutée.
      </p>
    );
  }

  // Prépare un nouveau travail (ou sa reprise) : rien n'est arrêté, nouvelle coupure possible.
  function startWork() {
    stopRequested.current = false;
    aborter.current = new AbortController();
  }

  // Bouton « Arrêter » : coupe l'envoi en cours ; les parties déjà faites sont gardées.
  function stopWork() {
    stopRequested.current = true;
    aborter.current?.abort();
  }

  // Après une erreur : si l'utilisateur a demandé l'arrêt, on l'indique simplement (vrai).
  function showStopped(total: number): boolean {
    if (!stopRequested.current) return false;
    setStatus({ step: "stopped", done: nextPart.current, total });
    return true;
  }

  // Transcrit un extrait. Si Google est saturé (limite gratuite ou surcharge),
  // on attend un peu puis on réessaie. En cas d'échec, l'erreur indique la cause.
  async function transcribePart(
    chunk: Blob,
    part: number,
    total: number,
  ): Promise<{ text: string; lite: boolean; unvocalized?: number }> {
    for (let attempt = 0; ; attempt++) {
      const used = versionRef.current;
      const pages = pageRanges.current?.[part - 1];
      const pageQuery = pages ? `&first=${pages.first}&last=${pages.last}` : "";
      const response = await fetch(
        `/api/transcribe?version=${used}${pageQuery}`,
        {
          method: "POST",
          body: chunk,
          signal: aborter.current?.signal,
        },
      );
      if (response.ok) return response.json();
      const retryable = response.status === 429 || response.status === 503;
      if (!retryable || attempt === MAX_RETRIES) {
        throw new Error(response.status === 429 ? "limite" : "autre");
      }
      const reason = response.status === 429 ? "limite" : "surcharge";
      setStatus({ step: "transcribing", part, total, waiting: reason });
      // On attend avant de réessayer, sauf si l'utilisateur change de version entre-temps.
      for (
        let second = 0;
        second < RETRY_SECONDS &&
        versionRef.current === used &&
        !stopRequested.current;
        second++
      ) {
        await wait(1);
      }
      if (stopRequested.current) throw new Error("arrêt");
      setStatus({ step: "transcribing", part, total, waiting: null });
    }
  }

  // Envoie une demande au serveur ; si Google est saturé, attend puis réessaie (comme la transcription).
  async function withRetry<T = { text: string }>(
    part: number,
    total: number,
    send: (version: Version) => Promise<Response>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const used = versionRef.current;
      const response = await send(used);
      if (response.ok) return response.json();
      const retryable = response.status === 429 || response.status === 503;
      if (!retryable || attempt === MAX_RETRIES) {
        throw new Error(response.status === 429 ? "limite" : "autre");
      }
      setStatus({
        step: "transcribing",
        part,
        total,
        waiting: response.status === 429 ? "limite" : "surcharge",
      });
      for (
        let second = 0;
        second < RETRY_SECONDS &&
        versionRef.current === used &&
        !stopRequested.current;
        second++
      ) {
        await wait(1);
      }
      if (stopRequested.current) throw new Error("arrêt");
      setStatus({ step: "transcribing", part, total, waiting: null });
    }
  }

  // Sous-titres : ajoute les harakat aux paragraphes et intertitres arabes (même méthode que les PDF
  // de livre), puis les remet mot par mot (`alignVocalized`) : hamza et ta marbuta ajoutées sont
  // acceptées (orthographe) ; un mot changé garde les lettres du conférencier, en rouge ; un mot
  // réuni ou coupé par l'IA reste tel quel. Les repères de temps ne sont pas envoyés.
  async function vocalizeBlocks(
    blocks: Block[],
    part: number,
    total: number,
  ): Promise<{ blocks: Block[]; failed: number }> {
    const targets = blocks
      .map((block, index) => (/[\u0600-\u06FF]/.test(block.text) ? index : -1))
      .filter((index) => index >= 0);
    if (targets.length === 0) return { blocks, failed: 0 };
    const sent = targets.map((index) => blocks[index].text);
    const { texts } = await withRetry<{ texts: unknown }>(
      part,
      total,
      (version) =>
        fetch("/api/vocalize", {
          method: "POST",
          signal: aborter.current?.signal,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ texts: sent, version }),
        }),
    );
    if (!Array.isArray(texts)) return { blocks, failed: sent.length };
    // Mot par mot : peu importe si l'IA a réuni ou coupé des paragraphes.
    const aligned = alignVocalized(
      sent,
      texts.map((text) => (typeof text === "string" ? text : "")),
    );
    const result = [...blocks];
    targets.forEach(
      (index, k) =>
        (result[index] = { ...blocks[index], text: aligned.texts[k] } as Block),
    );
    const failed = aligned.failed;
    return { blocks: result, failed };
  }

  // Sous-titres : traite les morceaux à partir de `nextPart` (mise en forme, harakat, versets).
  async function processSubtitleChunks() {
    const total = subChunks.current.length;
    try {
      for (let i = nextPart.current; i < total; i++) {
        if (stopRequested.current) throw new Error("arrêt");
        setStatus({ step: "transcribing", part: i + 1, total, waiting: null });
        const chunk = subChunks.current[i];
        const original = chunk.map((word) => word.text);
        // Sans IA (ou si l'IA a changé des mots) : paragraphes faits par le code.
        let blocks = buildParagraphs(chunk);
        let check = checkWords(original, original);
        let refused = 0;
        if (aiFormat) {
          const { text: answer } = await withRetry(i + 1, total, (version) =>
            fetch("/api/format", {
              method: "POST",
              signal: aborter.current?.signal,
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ text: original.join(" "), version }),
            }),
          );
          const formatted = readFormatted(chunk, answer);
          if (formatted.check.ok) {
            blocks = formatted.blocks;
            check = formatted.check;
          } else {
            refused = 1;
          }
        }
        let harakatFailed = 0;
        if (subHarakat) {
          const vocalized = await vocalizeBlocks(blocks, i + 1, total);
          blocks = vocalized.blocks;
          harakatFailed = vocalized.failed;
        }
        const { text, next } = blocksToText(blocks, stamps, stampNext.current);
        stampNext.current = next;
        // Versets du Coran : texte officiel (Tanzil). En cas d'échec, le texte reste tel quel.
        let finalText = text;
        try {
          const response = await fetch("/api/quran", {
            method: "POST",
            signal: aborter.current?.signal,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text }),
          });
          if (response.ok) finalText = (await response.json()).text;
        } catch (error) {
          if (stopRequested.current) throw error;
          console.error(error);
        }
        setParts((previous) => [...previous.slice(0, i), finalText]);
        setSubReport((previous) =>
          previous
            ? {
                ...previous,
                before: previous.before + check.before,
                after: previous.after + check.after,
                fillers: previous.fillers + check.fillers,
                repetitions: previous.repetitions + check.repetitions,
                removed: previous.removed + check.removed,
                refused: previous.refused + refused,
                harakatFailed: previous.harakatFailed + harakatFailed,
              }
            : previous,
        );
        nextPart.current = i + 1;
      }
      setStatus({ step: "done" });
    } catch (error) {
      if (showStopped(total)) return;
      console.error(error);
      const done = `${nextPart.current} partie(s) sur ${total} traitée(s).`;
      setStatus({
        step: "error",
        canResume: true,
        message:
          error instanceof Error && error.message === "limite"
            ? `La limite gratuite de Google est atteinte pour le moment. ${done} Cliquez sur « Reprendre » plus tard (dans quelques minutes, ou demain si la limite du jour est atteinte).`
            : `Le nettoyage s'est arrêté en cours de route. ${done} Cliquez sur « Reprendre » pour continuer.`,
      });
    }
  }

  // Sous-titres : lecture et nettoyage sans IA, puis traitement morceau par morceau.
  async function startSubtitles() {
    job.current = "subtitles";
    setStatus({ step: "preparing" });
    try {
      const raw = subFile ? await readTextFile(subFile) : subText;
      const { words, duplicates } = joinCues(parseSubtitles(raw));
      if (words.length === 0) throw new Error("vide");
      subChunks.current = splitChunks(words);
      setSectionLabels(subChunks.current.map(() => ""));
      setTitle(subFile ? subFile.name.replace(/\.[^.]+$/, "") : "Cours");
      setSubReport({
        duplicates,
        before: 0,
        after: 0,
        fillers: 0,
        repetitions: 0,
        removed: 0,
        refused: 0,
        harakatFailed: 0,
      });
      nextPart.current = 0;
      stampNext.current = 0;
    } catch (error) {
      console.error(error);
      setStatus({
        step: "error",
        canResume: false,
        message:
          error instanceof Error && error.message === "doc"
            ? "Ce fichier est dans l'ancien format Word (.doc). Ouvrez-le dans Word, puis « Enregistrer sous » au format .docx, et déposez le nouveau fichier."
            : "Aucun texte n'a été trouvé. Vérifiez qu'il s'agit bien d'un fichier de sous-titres (.srt, .vtt), d'un texte (.txt) ou d'un document Word (.docx).",
      });
      return;
    }
    await processSubtitleChunks();
  }

  // « Reprendre » : continue le travail interrompu (transcription ou sous-titres).
  function resume() {
    startWork();
    if (job.current === "subtitles") processSubtitleChunks();
    else transcribeRemainingParts();
  }

  // Verset coupé entre deux extraits : demandé au serveur (fichier Tanzil). Null en cas d'échec.
  async function joinVerseAcross(
    previous: string,
    next: string,
  ): Promise<[string, string] | null> {
    try {
      const response = await fetch("/api/quran", {
        method: "POST",
        signal: aborter.current?.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ previous, next }),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as {
        previous?: unknown;
        next?: unknown;
      };
      return typeof data.previous === "string" && typeof data.next === "string"
        ? [data.previous, data.next]
        : null;
    } catch (error) {
      if (stopRequested.current) throw error;
      console.error(error);
      return null;
    }
  }

  // Transcrit les extraits à partir de `nextPart`, à la suite des parties déjà obtenues.
  async function transcribeRemainingParts() {
    const total = chunks.current.length;
    // Copie locale des parties, pour lancer la relecture sur le texte complet à la fin.
    const collected = parts.slice(0, nextPart.current);
    try {
      for (let i = nextPart.current; i < total; i++) {
        if (stopRequested.current) throw new Error("arrêt");
        setStatus({ step: "transcribing", part: i + 1, total, waiting: null });
        const {
          text,
          lite,
          unvocalized = 0,
        } = await transcribePart(chunks.current[i], i + 1, total);
        let partText = text;
        // Audio : une phrase coupée entre deux extraits de 2 minutes est recollée. La fin de la phrase
        // rejoint l'extrait précédent, avant le repère de temps.
        const joined =
          !vocalizeOnly && i > 0
            ? joinCutSentence(collected[i - 1] ?? "", partText)
            : null;
        let before = joined ? joined[0] : null;
        if (joined) partText = joined[1];
        // Audio : un verset coupé entre les deux extraits est réuni (texte officiel entier),
        // à la fin de l'extrait précédent. En cas de problème, le texte reste tel quel.
        if (!vocalizeOnly && i > 0) {
          const previousText = before ?? collected[i - 1] ?? "";
          const across = await joinVerseAcross(previousText, partText);
          if (across && across[0] !== previousText) before = across[0];
          if (across) partText = across[1];
        }
        // Karaoké : nombre de mots de cet extrait recollés à la partie précédente (ils y sont dits
        // plus tard, pendant cet extrait). Un verset réuni compte pour un seul bloc, dans la partie
        // précédente : ses mots ne sont pas comptés ici.
        if (i > 0) {
          const grown =
            countWordUnits(before ?? collected[i - 1] ?? "") -
            countWordUnits(collected[i - 1] ?? "");
          const left = countWordUnits(text) - countWordUnits(partText);
          carries.current[i - 1] = Math.max(0, Math.min(grown, left));
        }
        const current = partText;
        if (before !== null) collected[i - 1] = before;
        collected[i] = current;
        setUnvocalized((previous) => previous + unvocalized);
        setParts((previous) =>
          before !== null
            ? [...previous.slice(0, i - 1), before, current]
            : [...previous.slice(0, i), current],
        );
        setLiteParts((previous) => [...previous.slice(0, i), lite]);
        nextPart.current = i + 1;
      }
      setStatus({ step: "done" });
      await proofread(collected);
    } catch (error) {
      if (showStopped(total)) return;
      console.error(error);
      const done = `${nextPart.current} partie(s) sur ${total} transcrite(s).`;
      setStatus({
        step: "error",
        canResume: true,
        message:
          error instanceof Error && error.message === "limite"
            ? `La limite gratuite de Google est atteinte pour le moment. ${done} Cliquez sur « Reprendre » plus tard (dans quelques minutes, ou demain si la limite du jour est atteinte).`
            : `La transcription s'est arrêtée en cours de route. ${done} Cliquez sur « Reprendre » pour continuer.`,
      });
    }
  }

  // ---------- Historique (dans ce navigateur) ----------

  async function refreshHistory() {
    try {
      setHistoryEntries(await listEntries());
      setHistoryAvailable(true);
    } catch (error) {
      console.error(error);
      setHistoryAvailable(false);
    }
  }

  // Rouvre un texte de l'historique, tel qu'il a été laissé.
  function openEntry(entry: HistoryEntry) {
    if (busy) return;
    stopWork();
    historyEntry.current = {
      id: entry.id,
      name: entry.name,
      createdAt: entry.createdAt,
      autoName: entry.autoName === true,
    };
    setHistoryId(entry.id);
    setSource(entry.source);
    setResultSource(entry.source);
    setResultInfo({
      kind: entry.kind,
      fileName: entry.fileName,
      playable: false,
    });
    // Le fichier choisi auparavant ne correspond pas à ce texte (lecteur, minutage).
    if (entry.source === "fichier") setFile(null);
    setParts(entry.parts);
    setSectionLabels(entry.sectionLabels);
    setLiteParts(entry.liteParts);
    setSuggestions(entry.suggestions);
    setCheck(
      entry.checkFound === null
        ? { step: "idle" }
        : { step: "done", found: entry.checkFound },
    );
    setTitle(entry.title);
    setTranscribedRange(entry.transcribedRange);
    setVocalizedPages(entry.vocalizedPages);
    setSubReport(entry.subReport as SubReport | null);
    setUnvocalized(entry.unvocalized);
    setTranslation(entry.translation);
    setTranslationError("");
    setEditing(null);
    setDeleted(null);
    setOpenQuran(null);
    setFreeEdit(null);
    chunks.current = [];
    nextPart.current = 0;
    setStatus({ step: "done" });
    // Le texte rouvert est déjà enregistré tel quel : pas de nouvel enregistrement inutile.
    lastSaved.current = JSON.stringify({
      source: entry.source,
      kind: entry.kind,
      fileName: entry.fileName,
      complete: true,
      parts: entry.parts,
      sectionLabels: entry.sectionLabels,
      liteParts: entry.liteParts,
      suggestions: entry.suggestions,
      checkFound: entry.checkFound,
      title: entry.title,
      transcribedRange: entry.transcribedRange,
      vocalizedPages: entry.vocalizedPages,
      subReport: entry.subReport,
      unvocalized: entry.unvocalized,
      translation: entry.translation,
    });
    setShowHistory(false);
    setHistoryMessage("");
    window.scrollTo({ top: 0 });
  }

  async function renameEntry(entry: HistoryEntry, name: string) {
    await saveEntry({ ...entry, name, autoName: false, updatedAt: Date.now() });
    if (historyEntry.current?.id === entry.id) {
      historyEntry.current.name = name;
      historyEntry.current.autoName = false;
    }
    await refreshHistory();
  }

  async function removeEntry(entry: HistoryEntry) {
    await deleteEntry(entry.id);
    // Le texte affiché reste à l'écran ; s'il est encore modifié, il sera réenregistré.
    if (historyEntry.current?.id === entry.id) {
      historyEntry.current = null;
      setHistoryId(null);
      lastSaved.current = "";
    }
    await refreshHistory();
  }

  async function clearHistory() {
    await clearEntries();
    historyEntry.current = null;
    setHistoryId(null);
    await refreshHistory();
  }

  async function exportHistory() {
    const entries = await listEntries();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(exportFile(entries));
    link.download = `Harakat Nass - historique ${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
    setHistoryMessage(
      `${entries.length} texte(s) exporté(s) dans le fichier téléchargé.`,
    );
  }

  async function importHistory(chosen: File) {
    try {
      const count = await importEntries(readExport(await chosen.text()));
      setHistoryMessage(
        count > 0
          ? `${count} texte(s) ajouté(s) à l'historique.`
          : "Aucun nouveau texte : ils sont déjà tous dans l'historique.",
      );
      await refreshHistory();
    } catch (error) {
      console.error(error);
      setHistoryMessage(
        "Ce fichier n'a pas pu être importé : choisissez un fichier exporté depuis l'historique de Harakat Nass.",
      );
    }
  }

  async function handleTranscribe(event: React.FormEvent) {
    event.preventDefault();
    if (!canStart) return;
    startWork();
    setResultSource(source);
    // Nouveau texte : nouvelle entrée dans l'historique, nature et nom du fichier notés.
    const kind = subMode
      ? "soustitres"
      : textMode
        ? "texte"
        : pdfMode
          ? "pdf"
          : "media";
    setResultInfo({
      kind,
      fileName: subMode
        ? (subFile?.name ?? "Sous-titres collés")
        : textMode || !file
          ? "Texte collé"
          : file.name,
      playable: kind === "media",
    });
    historyEntry.current = null;
    setHistoryId(null);
    lastSaved.current = "";
    speech.current = { ready: new Map(), loading: new Map() };
    carries.current = [];
    anchors.current = new Map();
    setTranscribedRange(null);
    setVocalizedPages(null);
    setParts([]);
    setLiteParts([]);
    setEditing(null);
    setDeleted(null);
    setOpenQuran(null);
    setSuggestions({});
    setCheck({ step: "idle" });
    setTranslation(null);
    setTranslationError("");
    setSubReport(null);
    setFreeEdit(null);
    setUnvocalized(0);

    if (subMode) {
      await startSubtitles();
      return;
    }
    job.current = "media";
    try {
      setStatus({ step: "preparing" });
      if (textMode) {
        const pieces = splitText(pastedText.trim());
        chunks.current = pieces.map(
          (piece) => new Blob([piece], { type: "text/plain;charset=utf-8" }),
        );
        pageRanges.current = null;
        setSectionLabels(
          pieces.length > 1
            ? pieces.map((_, index) => `Partie ${index + 1}`)
            : [""],
        );
      } else if (file && isPdf(file)) {
        // Tout le document, ou seulement les pages choisies : leurs vrais numéros sont gardés.
        const pages = wholePdf ? null : pageSelection.range;
        const pdfChunks = await splitPdf(file, pages);
        setVocalizedPages(pages);
        chunks.current = pdfChunks.map((chunk) => chunk.blob);
        pageRanges.current = pdfChunks.map(({ firstPage, lastPage }) => ({
          first: firstPage,
          last: lastPage,
        }));
        setSectionLabels(
          pdfChunks.map(({ firstPage, lastPage }) =>
            firstPage === lastPage
              ? `Page ${firstPage}`
              : `Pages ${firstPage} à ${lastPage}`,
          ),
        );
      } else if (file) {
        // Tout le fichier, ou seulement la partie choisie : le minutage garde les vraies heures.
        const range = wholeFile ? null : selection.range;
        chunks.current = await splitIntoWavChunks(file, range ?? undefined);
        pageRanges.current = null;
        setTranscribedRange(range);
        setSectionLabels(
          chunks.current.map((_, index) =>
            formatTime((range?.start ?? 0) + index * CHUNK_SECONDS),
          ),
        );
      }
      nextPart.current = 0;
    } catch (error) {
      console.error(error);
      setStatus({
        step: "error",
        canResume: false,
        message:
          error instanceof PageTooLargeError
            ? `Ce PDF contient une ${error.message} trop lourde pour être envoyée (scan en très haute qualité). Essayez avec un PDF plus léger.`
            : pdfMode
              ? "Ce PDF n'a pas pu être lu. Vérifiez qu'il n'est pas protégé par un mot de passe."
              : "Ce fichier n'a pas pu être lu. Vérifiez qu'il s'agit bien d'un fichier audio ou vidéo. S'il est très long, essayez avec un fichier plus court.",
      });
      return;
    }

    // Arrêt demandé pendant la préparation du fichier : rien n'a été envoyé.
    if (showStopped(chunks.current.length)) return;
    await transcribeRemainingParts();
  }

  // Place le lecteur au début de la partie cliquée et lance la lecture.
  function playFrom(seconds: number) {
    if (!player.current) return;
    player.current.currentTime = seconds;
    player.current.play().catch(() => {});
  }

  // Relecture du texte complet : les mots probablement faux passent en rouge,
  // avec une correction proposée.
  async function proofread(texts: string[]) {
    setCheck({ step: "checking" });
    try {
      // Les mots déjà signalés pendant la transcription sont envoyés avec leurs marques ⟦ ⟧,
      // pour recevoir eux aussi des propositions de correction.
      const plain = removeFixedMarks(
        texts.filter((text) => text.trim() !== "").join("\n"),
      );
      const response = await fetch("/api/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: plain, version: versionRef.current }),
      });
      const data = await response.json();
      if (!response.ok) {
        setCheck({ step: "error", message: data.error });
        return;
      }
      const issues: Issue[] = data.issues;
      setSuggestions((previous) => ({
        ...previous,
        ...Object.fromEntries(issues.map((issue) => [issue.word, issue])),
      }));
      setParts((previous) =>
        previous.map((text) =>
          issues.reduce((marked, issue) => markWord(marked, issue.word), text),
        ),
      );
      setCheck({ step: "done", found: issues.length });
    } catch (error) {
      console.error(error);
      setCheck({
        step: "error",
        message:
          "La relecture n'a pas pu être réalisée. Réessayez dans un instant.",
      });
    }
  }

  // Le mot en cours de correction, tel qu'il est écrit dans le texte.
  function editedWord(edit: Editing): string {
    const text = parts[edit.part] ?? "";
    return "n" in edit.target
      ? markAt(text, edit.target.n)
      : text.slice(edit.target.start, edit.target.end);
  }

  // Ouvre la fenêtre de correction pour un mot marqué (numéro n) ou un mot ordinaire (position).
  function startEditing(
    part: number,
    target: Editing["target"],
    value: string,
  ) {
    setEditing({ part, target, value });
    setSuggesting({ step: "idle" });
  }

  // Remplace le mot en cours de correction. Il devient « corrigé » : souligné en vert,
  // et toujours modifiable (avec le mot d'origine proposé dans la liste).
  function confirmWord(word: string) {
    if (!editing || word.trim() === "") return;
    const { part, target } = editing;
    const current = editedWord(editing);
    const chosen = word.trim();
    setSuggestions((previous) => {
      const known = previous[current];
      const choices = [...new Set([...(known?.suggestions ?? []), current])];
      return {
        ...previous,
        [chosen]: {
          word: chosen,
          suggestions: choices.filter((choice) => choice !== chosen),
          reason: known?.reason ?? "",
        },
      };
    });
    setParts((previous) =>
      previous.map((text, index) => {
        if (index !== part) return text;
        return "n" in target
          ? fixMark(text, target.n, chosen)
          : replaceRange(text, target.start, target.end, chosen);
      }),
    );
    setEditing(null);
    setDeleted(null);
  }

  // Supprime le mot en cours de correction (mot ajouté par erreur), avec un espace.
  // Le texte d'avant est gardé pour pouvoir rétablir le mot.
  function deleteWord() {
    if (!editing) return;
    const { part, target } = editing;
    setDeleted({ word: removeMarks(editedWord(editing)), parts });
    setParts((previous) =>
      previous.map((text, index) => {
        if (index !== part) return text;
        return "n" in target
          ? removeMark(text, target.n)
          : removeRange(text, target.start, target.end);
      }),
    );
    setEditing(null);
  }

  // Demande à l'IA quelques mots possibles pour le mot en cours de correction,
  // d'après la phrase autour (seulement quand l'utilisateur clique sur le bouton).
  async function askSuggestions() {
    if (!editing) return;
    const word = editedWord(editing);
    const plain = removeMarks(parts[editing.part] ?? "");
    const at = Math.max(0, plain.indexOf(word));
    const context = plain.slice(Math.max(0, at - 300), at + word.length + 300);
    setSuggesting({ step: "loading" });
    try {
      const response = await fetch("/api/suggest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ word, context, version: versionRef.current }),
      });
      const data = await response.json();
      if (!response.ok) {
        setSuggesting({ step: "error", message: data.error });
        return;
      }
      const issue: Issue = data.issue;
      setSuggestions((previous) => {
        const known = previous[word];
        return {
          ...previous,
          [word]: {
            word,
            suggestions: [
              ...new Set([...issue.suggestions, ...(known?.suggestions ?? [])]),
            ].slice(0, 6),
            reason: issue.reason || known?.reason || "",
          },
        };
      });
      setSuggesting(
        issue.suggestions.length > 0
          ? { step: "idle" }
          : {
              step: "error",
              message: "Aucune proposition : écrivez votre correction.",
            },
      );
    } catch (error) {
      console.error(error);
      setSuggesting({
        step: "error",
        message:
          "Les propositions n'ont pas pu être obtenues. Écrivez votre correction.",
      });
    }
  }

  // Fenêtre de correction : mots proposés, bouton « Proposer des corrections », saisie libre.
  function correctionPanel(kind: "doubt" | "fixed" | "plain") {
    if (!editing) return null;
    const current = editedWord(editing);
    const known = suggestions[current];
    return (
      <span className="no-print my-1 inline-flex max-w-full flex-col gap-2 rounded-lg border border-stone-300 bg-white p-3 align-middle font-sans text-base shadow-sm">
        {known?.reason && (
          <span dir="ltr" className="text-left text-sm text-stone-600">
            <MixedText text={known.reason} />
          </span>
        )}
        {known && known.suggestions.length > 0 && (
          <span
            dir="ltr"
            className="flex flex-wrap items-center gap-2 text-left text-sm"
          >
            <span className="text-stone-600">Mots proposés :</span>
            {known.suggestions.map((choice) => (
              <button
                key={choice}
                type="button"
                onClick={() => confirmWord(choice)}
                className="font-arabic rounded-lg border border-brand-600 bg-brand-50 px-3 py-1 text-xl text-brand-900 hover:bg-brand-100"
              >
                {choice}
              </button>
            ))}
          </span>
        )}
        <span
          dir="ltr"
          className="flex flex-wrap items-center gap-2 text-left text-sm"
        >
          {suggesting.step === "loading" ? (
            <span className="text-stone-600">Recherche de propositions…</span>
          ) : (
            <button
              type="button"
              onClick={askSuggestions}
              className="rounded border border-gold-400 bg-gold-100 px-3 py-1 text-gold-700 hover:bg-gold-200"
            >
              ✨{" "}
              {known && known.suggestions.length > 0
                ? "Autres propositions"
                : "Proposer des corrections"}
            </button>
          )}
          {suggesting.step === "error" && (
            <span className="text-red-700">{suggesting.message}</span>
          )}
        </span>
        <span dir="ltr" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-stone-600">
            {known && known.suggestions.length > 0
              ? "Ou écrivez :"
              : "Votre correction :"}
          </span>
          <input
            dir="auto"
            autoFocus
            value={editing.value}
            onChange={(event) =>
              setEditing({ ...editing, value: event.target.value })
            }
            onKeyDown={(event) => {
              if (event.key === "Enter") confirmWord(editing.value);
              if (event.key === "Escape") setEditing(null);
            }}
            className="font-arabic w-44 rounded border border-stone-400 px-2 py-0.5 text-xl"
          />
          <button
            type="button"
            onClick={() => confirmWord(editing.value)}
            className="rounded bg-brand-700 px-3 py-1 text-white"
          >
            Corriger
          </button>
          {kind === "doubt" && (
            <button
              type="button"
              onClick={() => confirmWord(current)}
              className="rounded border border-stone-300 bg-white px-3 py-1 text-stone-700"
            >
              C&apos;est juste
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditing(null)}
            className="px-2 py-1 text-stone-500"
          >
            Annuler
          </button>
        </span>
        {showPlayer &&
          resultInfo?.playable &&
          editingWord.current?.part === editing?.part &&
          chunks.current[editingWord.current?.chunk ?? -1] && (
            <span
              dir="ltr"
              className="flex flex-wrap items-center gap-2 border-t border-stone-200 pt-2 text-sm"
            >
              <button
                type="button"
                onClick={listenToWord}
                className="rounded border border-brand-400 bg-brand-50 px-3 py-1 text-brand-800 hover:bg-brand-100"
              >
                ▶ Écouter ce mot
              </button>
              {karaoke &&
                editingWord.current?.offset != null &&
                Math.floor(editingWord.current.offset / CHUNK_SECONDS) ===
                  editingWord.current.chunk && (
                  <button
                    type="button"
                    onClick={anchorWord}
                    title="Le karaoké se recale : ce mot est celui qu'on entendait au moment du clic"
                    className="rounded border border-[#e3c15a] bg-[#fbf0c8] px-3 py-1 text-brand-900 hover:bg-[#f8dd8a]"
                  >
                    🎯 On entend ce mot maintenant : recaler le karaoké
                  </button>
                )}
            </span>
          )}
        <span
          dir="ltr"
          className="flex flex-wrap items-center gap-2 border-t border-stone-200 pt-2 text-sm"
        >
          <span className="text-stone-600">Mot en trop ?</span>
          <button
            type="button"
            onClick={deleteWord}
            className="rounded border border-red-300 bg-red-50 px-3 py-1 text-red-700 hover:bg-red-100"
          >
            🗑 Supprimer ce mot
          </button>
        </span>
      </span>
    );
  }

  // Retient le rang du mot cliqué parmi les mots de sa partie (avant que la fenêtre de
  // correction ne le remplace), pour « Écouter ce mot ».
  function rememberWord(element: Element, part: number) {
    editingWord.current = null;
    // Le mot appartient à l'extrait de sa partie, ou au suivant s'il est dans la fin recollée.
    for (const chunk of [part, part + 1]) {
      const { elements, weights } = chunkWords(chunk, carries.current);
      const index = elements.indexOf(element);
      if (index < 0) continue;
      const media = player.current;
      const offset = media
        ? media.currentTime - (transcribedRange?.start ?? 0)
        : null;
      editingWord.current = { part, chunk, index, weights, offset };
      return;
    }
  }

  // Recalage : le mot cliqué est celui qu'on entendait au moment du clic. Le karaoké de cet extrait
  // repart de là (les mots avant et après sont répartis de part et d'autre).
  function anchorWord() {
    const word = editingWord.current;
    if (!word || word.offset === null) return;
    const time = Math.max(0, word.offset - word.chunk * CHUNK_SECONDS - 0.3);
    const list = (anchors.current.get(word.chunk) ?? []).filter(
      (anchor) => anchor.index !== word.index,
    );
    anchors.current.set(word.chunk, [...list, { index: word.index, time }]);
    highlighted.current?.classList.remove("karaoke-word");
    highlighted.current = null;
    setEditing(null);
  }

  // Lecture à partir du mot en cours de correction (une seconde avant, position estimée).
  async function listenToWord() {
    const word = editingWord.current;
    const blob = word && chunks.current[word.chunk];
    if (!word || !blob) return;
    const known = await requestSpeech(speech.current, word.chunk, blob);
    const start = transcribedRange?.start ?? 0;
    const time =
      start +
      word.chunk * CHUNK_SECONDS +
      wordStart(
        word.weights,
        known,
        word.index,
        anchors.current.get(word.chunk),
      );
    playFrom(Math.max(start, time - 1));
  }

  // Mot marqué : en rouge (à vérifier) ou souligné en vert (corrigé), cliquable ;
  // ou fenêtre de correction s'il est en cours de correction.
  function renderMark(part: number) {
    return function MarkedWord(
      n: number,
      word: string,
      kind: "doubt" | "fixed",
    ) {
      if (
        editing?.part === part &&
        "n" in editing.target &&
        editing.target.n === n
      ) {
        return correctionPanel(kind);
      }
      return (
        <button
          type="button"
          title={
            kind === "doubt"
              ? "Mot à vérifier : cliquez pour le corriger"
              : "Mot corrigé : cliquez pour le modifier"
          }
          data-k=""
          onClick={(event) => {
            rememberWord(event.currentTarget, part);
            startEditing(part, { n }, markAt(parts[part], n));
          }}
          className={
            kind === "doubt"
              ? "text-red-600 underline decoration-dotted underline-offset-4 hover:bg-red-50"
              : "underline decoration-brand-500 decoration-dotted underline-offset-4 hover:bg-brand-50 print:no-underline"
          }
        >
          {word}
        </button>
      );
    };
  }

  // Mot ordinaire (ni rouge, ni vert) : cliquable aussi, pour corriger une erreur non signalée.
  function renderWord(part: number) {
    return function PlainWord(start: number, end: number, word: string) {
      const target = editing?.target;
      if (
        editing?.part === part &&
        target &&
        "start" in target &&
        target.start === start
      ) {
        return correctionPanel("plain");
      }
      return (
        <span
          role="button"
          tabIndex={-1}
          title="Cliquez pour corriger ce mot"
          data-k=""
          onClick={(event) => {
            rememberWord(event.currentTarget, part);
            startEditing(part, { start, end }, parts[part].slice(start, end));
          }}
          className="cursor-pointer rounded hover:bg-gold-100"
        >
          {word}
        </span>
      );
    };
  }

  // Passage coranique : texte officiel sur fond doré avec sa référence ; un clic ouvre une fenêtre
  // pour annuler le remplacement (fausse détection) ou le rétablir.
  function renderQuran(part: number) {
    return function QuranPassage(
      n: number,
      passage: { text: string; on: boolean; reference: string },
    ) {
      const open = openQuran?.part === part && openQuran.n === n;
      return (
        <>
          <button
            type="button"
            title={
              passage.on
                ? `Verset remplacé par le texte officiel : ${passage.reference}. Cliquez pour les détails.`
                : "Remplacement annulé (texte de l'IA). Cliquez pour rétablir le texte officiel."
            }
            data-k="q"
            onClick={() => setOpenQuran(open ? null : { part, n })}
            className={
              passage.on
                ? "rounded-lg bg-gold-100/70 px-1 ring-1 ring-gold-200 hover:bg-gold-100 print:bg-transparent print:ring-0"
                : "rounded-lg border border-dashed border-stone-300 px-1 hover:bg-stone-50 print:border-0"
            }
          >
            {passage.on ? (
              <>
                {quranBrackets(passage.text, passage.reference)}{" "}
                <bdi
                  dir="ltr"
                  className="font-sans text-sm whitespace-nowrap text-gold-700"
                >
                  <span className="no-print" aria-hidden>
                    📖{" "}
                  </span>
                  ({passage.reference})
                </bdi>
              </>
            ) : (
              passage.text
            )}
          </button>
          {open && (
            <span
              dir="ltr"
              className="no-print my-1 flex max-w-full flex-col gap-2 rounded-lg border border-gold-200 bg-white p-3 text-left font-sans text-base shadow-sm"
            >
              <span className="text-sm text-stone-700">
                {passage.on
                  ? `Verset reconnu et remplacé par le texte officiel du Coran (Tanzil). Référence : ${passage.reference}.`
                  : "Remplacement annulé : c'est le texte de l'IA qui est affiché et téléchargé."}
              </span>
              <span className="flex flex-wrap gap-2 text-sm">
                <button
                  type="button"
                  onClick={() => {
                    setParts((previous) =>
                      previous.map((text, index) =>
                        index === part ? toggleQuran(text, n) : text,
                      ),
                    );
                    setOpenQuran(null);
                  }}
                  className={
                    passage.on
                      ? "rounded border border-stone-300 bg-white px-3 py-1 text-stone-700"
                      : "rounded bg-brand-700 px-3 py-1 text-white"
                  }
                >
                  {passage.on
                    ? "Annuler le remplacement (remettre le texte de l'IA)"
                    : "Rétablir le texte officiel"}
                </button>
                <button
                  type="button"
                  onClick={() => setOpenQuran(null)}
                  className="px-2 py-1 text-stone-500"
                >
                  Fermer
                </button>
              </span>
            </span>
          )}
        </>
      );
    };
  }

  // Télécharge le même contenu que le PDF au format Word (.docx), modifiable.
  async function handleWordDownload() {
    const baseName = subMode
      ? title.trim() || "sous-titres"
      : textMode
        ? "texte"
        : resultFileName.replace(/\.[^.]+$/, "");
    setWordError("");
    try {
      // La bibliothèque Word n'est chargée qu'au moment du clic, pour garder la page légère.
      const { buildWordFile } = await import("@/lib/word");
      const blob = await buildWordFile({
        title: subMode
          ? title.trim() || "Sous-titres"
          : resultVocalizeOnly
            ? `Texte avec harakat${pagesLabel}`
            : `Transcription${rangeLabel}`,
        fileName: resultFileName,
        sections: parts
          .map((text, index) => ({
            time:
              resultIsPdf && text.includes("— Page")
                ? ""
                : (sectionLabels[index] ?? ""),
            text: shown(text),
          }))
          .filter((section) => section.text.trim() !== ""),
        translation: translation && {
          label: translation.label,
          text: shown(translation.text),
        },
      });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = subMode
        ? `${baseName}.docx`
        : `${baseName} - ${resultVocalizeOnly ? "harakat" : "transcription"}.docx`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (error) {
      console.error(error);
      setWordError(
        "Le fichier Word n'a pas pu être créé. Réessayez dans un instant.",
      );
    }
  }

  // Télécharge un vrai PDF, fabriqué par le serveur (même contenu que l'écran, sans interface).
  async function handlePdfDownload() {
    const docTitle = subMode
      ? title.trim() || "Sous-titres"
      : resultVocalizeOnly
        ? `Texte avec harakat${pagesLabel}`
        : `Transcription${rangeLabel}`;
    const fileName = resultFileName;
    const notices: { text: string; tone: "amber" | "red" | "green" }[] = [
      {
        text: "Texte non relu : il peut contenir des erreurs de transcription ou de harakat.",
        tone: "amber",
      },
    ];
    if (doubtCount > 0) {
      notices.push({
        text: "En rouge : mots dont l'orthographe ou les harakat sont à vérifier.",
        tone: "red",
      });
    }
    if (hasQuran) {
      notices.push({
        text: "En vert, entre ﴿ ﴾ : versets du Coran remplacés par le texte officiel de Tanzil (tanzil.net), avec leur référence.",
        tone: "green",
      });
    }
    setPdfState({ step: "making" });
    try {
      const response = await fetch("/api/pdf", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: docTitle,
          subtitle: fileName,
          notices,
          sections: parts
            .map((text, index) => ({
              label:
                resultIsPdf && text.includes("— Page")
                  ? ""
                  : (sectionLabels[index] ?? ""),
              text: shown(text),
            }))
            .filter((section) => section.text.trim() !== ""),
          translation: translation && {
            label: translation.label,
            text: shown(translation.text),
          },
        }),
      });
      if (!response.ok) throw new Error(`PDF : ${response.status}`);
      const blob = await response.blob();
      const baseName = subMode ? docTitle : fileName.replace(/\.[^.]+$/, "");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `${baseName}${subMode ? "" : resultVocalizeOnly ? " - harakat" : " - transcription"}.pdf`;
      link.click();
      URL.revokeObjectURL(link.href);
      setPdfState({ step: "idle" });
    } catch (error) {
      console.error(error);
      setPdfState({ step: "error" });
    }
  }

  async function handleTranslate(code: string, label: string) {
    setTranslating(true);
    setTranslationError("");
    try {
      const response = await fetch("/api/translate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: plainLines(removeMarks(transcript)),
          language: code,
          version: versionRef.current,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setTranslationError(data.error);
        return;
      }
      setTranslation({ label, text: removeMarks(data.text) });
    } catch (error) {
      console.error(error);
      setTranslationError(
        "La traduction n'a pas pu être réalisée. Réessayez dans un instant.",
      );
    } finally {
      setTranslating(false);
    }
  }

  // Lecteur audio ou vidéo du fichier choisi. Quand il change de place, il reprend
  // au même moment (et continue de jouer s'il était en lecture).
  // `compact` : plus petit sous la zone de dépôt, pour garder le bouton « Transcrire » visible.
  function renderPlayer(compact = false) {
    return isVideo ? (
      <video
        ref={attachPlayer}
        src={mediaUrl ?? undefined}
        controls
        onLoadedMetadata={(event) =>
          setMediaDuration(event.currentTarget.duration || null)
        }
        className={`w-full rounded-xl bg-black ${compact ? "max-h-72" : "max-h-64 lg:max-h-[75vh]"}`}
      />
    ) : (
      <audio
        ref={attachPlayer}
        src={mediaUrl ?? undefined}
        controls
        onLoadedMetadata={(event) =>
          setMediaDuration(event.currentTarget.duration || null)
        }
        className="w-full"
      />
    );
  }

  if (showHistory) {
    return (
      <div>
        <History
          entries={historyEntries}
          available={historyAvailable}
          currentId={historyId}
          onOpen={openEntry}
          onRename={renameEntry}
          onDelete={removeEntry}
          onClear={clearHistory}
          onExport={exportHistory}
          onImport={importHistory}
          onClose={() => {
            setShowHistory(false);
            setHistoryMessage("");
          }}
        />
        {historyMessage && (
          <p
            role="status"
            className="mx-auto mt-4 max-w-3xl rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-brand-900"
          >
            {historyMessage}
          </p>
        )}
      </div>
    );
  }

  return (
    <div>
      <form
        onSubmit={handleTranscribe}
        className="no-print mx-auto max-w-3xl space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-gold-200 bg-paper p-1">
            {(
              [
                ["fichier", "Fichier"],
                ["texte", "Coller un texte"],
                ["soustitres", "Sous-titres"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                disabled={busy}
                onClick={() => {
                  setSource(value);
                }}
                className={`rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap sm:px-4 ${
                  source === value
                    ? "bg-brand-700 text-white"
                    : "text-stone-700 hover:bg-stone-100"
                }`}
              >
                {value === "texte" ? (
                  <>
                    <span className="sm:hidden">Texte</span>
                    <span className="hidden sm:inline">{label}</span>
                  </>
                ) : (
                  label
                )}
                {value === "fichier" && (
                  <span className="hidden sm:inline"> (audio, vidéo, PDF)</span>
                )}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setShowHistory(true);
              refreshHistory();
            }}
            title="Textes déjà transcrits ou vocalisés, gardés dans ce navigateur"
            className="rounded-xl border border-gold-200 bg-paper px-3 py-2 text-sm font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
          >
            🕘 Historique
          </button>
        </div>

        {subMode ? (
          <div className="space-y-3">
            <label className="group block cursor-pointer rounded-2xl border-2 border-dashed border-gold-400 bg-paper px-6 py-6 text-center transition hover:border-brand-500 hover:bg-brand-50">
              <span
                dir="auto"
                className="block text-lg font-medium text-stone-800"
              >
                {subFile ? subFile.name : "Choisir un fichier de sous-titres"}
              </span>
              <span className="mt-1 block text-sm text-stone-500">
                .srt, .vtt, .txt ou Word (.docx) : sous-titres d&apos;un cours,
                d&apos;une conférence, transcription YouTube copiée
              </span>
              <input
                type="file"
                accept=".srt,.vtt,.txt,.docx,.doc,text/plain,text/vtt,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                className="sr-only"
                disabled={busy}
                onChange={(event) => {
                  setSubFile(event.target.files?.[0] ?? null);
                  setStatus({ step: "idle" });
                }}
              />
            </label>
            {subFile ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => setSubFile(null)}
                className="text-sm text-stone-600 underline"
              >
                Retirer le fichier (pour coller un texte à la place)
              </button>
            ) : (
              <textarea
                dir="auto"
                value={subText}
                onChange={(event) => setSubText(event.target.value)}
                disabled={busy}
                placeholder="… ou collez ici les sous-titres ou la transcription (avec ou sans horaires)"
                rows={6}
                className="block w-full rounded-2xl border-2 border-gold-400 bg-paper px-5 py-4 text-base leading-relaxed text-stone-900 placeholder:text-stone-400 focus:border-brand-500 focus:outline-none"
              />
            )}
            <fieldset
              disabled={busy}
              className="space-y-3 rounded-2xl border border-gold-200 bg-paper px-4 py-3"
            >
              <legend className="px-1 text-sm font-medium text-stone-700">
                Options
              </legend>
              <label className="flex cursor-pointer gap-2">
                <input
                  type="checkbox"
                  checked={aiFormat}
                  onChange={(event) => setAiFormat(event.target.checked)}
                  style={{ accentColor: "#145433" }}
                  className="mt-1"
                />
                <span>
                  <span className="block font-medium text-stone-900">
                    Mise en forme par l&apos;IA
                  </span>
                  <span className="block text-sm text-stone-600">
                    Ponctuation, paragraphes, intertitres, hésitations retirées
                    (« euh », « ممم »…). Les mots du conférencier ne sont jamais
                    changés : c&apos;est vérifié.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer gap-2">
                <input
                  type="checkbox"
                  checked={subHarakat}
                  onChange={(event) => setSubHarakat(event.target.checked)}
                  style={{ accentColor: "#145433" }}
                  className="mt-1"
                />
                <span className="font-medium text-stone-900">
                  Ajouter les harakat au texte arabe
                </span>
              </label>
              <div>
                <span className="block font-medium text-stone-900">
                  Repères de temps
                </span>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-stone-700">
                  {(
                    [
                      ["aucun", "Aucun"],
                      ["paragraphe", "Un par paragraphe"],
                      ["5min", "Toutes les 5 minutes"],
                    ] as const
                  ).map(([value, label]) => (
                    <label
                      key={value}
                      className="flex cursor-pointer items-center gap-1.5"
                    >
                      <input
                        type="radio"
                        name="stamps"
                        checked={stamps === value}
                        onChange={() => setStamps(value)}
                        style={{ accentColor: "#145433" }}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            </fieldset>
          </div>
        ) : textMode ? (
          <textarea
            dir="rtl"
            lang="ar"
            value={pastedText}
            onChange={(event) => setPastedText(event.target.value)}
            disabled={busy}
            placeholder="الصق النص العربي هنا… (collez ici votre texte arabe)"
            rows={10}
            className="font-arabic block w-full rounded-2xl border-2 border-gold-400 bg-paper px-5 py-4 text-2xl leading-[2.1] text-stone-900 placeholder:text-stone-400 focus:border-brand-500 focus:outline-none"
          />
        ) : (
          <label className="group block cursor-pointer rounded-2xl border-2 border-dashed border-gold-400 bg-paper px-6 py-10 text-center transition hover:border-brand-500 hover:bg-brand-50">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="mx-auto mb-3 h-10 w-10 text-gold-500 transition group-hover:text-brand-600"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 16V4m0 0l-4.5 4.5M12 4l4.5 4.5" />
              <path d="M4 15v3a2 2 0 002 2h12a2 2 0 002-2v-3" />
            </svg>
            <span
              dir="auto"
              className="block text-lg font-medium text-stone-800"
            >
              {file ? file.name : "Choisir un fichier audio, vidéo ou PDF"}
            </span>
            <span className="mt-1 block text-sm text-stone-500">
              MP3, WAV, M4A, MP4, MOV… pour transcrire ; PDF pour ajouter les
              harakat à un texte
            </span>
            <input
              type="file"
              accept="audio/*,video/*,application/pdf,.pdf"
              className="sr-only"
              disabled={busy}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                setMediaDuration(null);
                setRangeFrom("");
                setRangeTo("");
                setPdfPageCount(null);
                setWholePdf(true);
                setPageFrom("");
                setPageTo("");
                setStatus({ step: "idle" });
              }}
            />
          </label>
        )}

        {showPlayer && !sideBySide && renderPlayer(true)}

        {showPlayer && (
          <fieldset
            disabled={busy}
            className="space-y-3 rounded-2xl border border-gold-200 bg-paper px-4 py-3"
          >
            <legend className="px-1 text-sm font-medium text-stone-700">
              Partie à transcrire
            </legend>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-stone-800">
              {(
                [
                  [true, "Tout le fichier"],
                  [false, "Une partie seulement"],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={label}
                  className="flex cursor-pointer items-center gap-2"
                >
                  <input
                    type="radio"
                    name="partie"
                    checked={wholeFile === value}
                    onChange={() => setWholeFile(value)}
                    style={{ accentColor: "#145433" }}
                  />
                  {label}
                  {value && mediaDuration !== null && (
                    <span className="text-sm text-stone-500">
                      ({formatTime(mediaDuration)})
                    </span>
                  )}
                </label>
              ))}
            </div>
            {!wholeFile && (
              <div className="space-y-2">
                <div className="grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      ["De", rangeFrom, setRangeFrom, "0:00"],
                      [
                        "À",
                        rangeTo,
                        setRangeTo,
                        mediaDuration !== null
                          ? formatTime(mediaDuration)
                          : "fin",
                      ],
                    ] as const
                  ).map(([label, value, setValue, placeholder]) => (
                    <div key={label} className="flex items-center gap-2">
                      <span className="w-6 font-medium text-stone-800">
                        {label}
                      </span>
                      <input
                        value={value}
                        onChange={(event) => setValue(event.target.value)}
                        placeholder={placeholder}
                        aria-label={
                          label === "De" ? "Début (heure)" : "Fin (heure)"
                        }
                        inputMode="numeric"
                        dir="ltr"
                        className="w-24 rounded-lg border border-stone-300 bg-white px-2 py-1 font-mono"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setValue(formatTime(player.current?.currentTime ?? 0))
                        }
                        className="rounded-lg border border-gold-400 bg-gold-100 px-2 py-1 text-sm text-gold-700 hover:bg-gold-200"
                      >
                        Position du lecteur
                      </button>
                    </div>
                  ))}
                </div>
                <p className="text-sm text-stone-600">
                  Écoutez le fichier, mettez en pause au bon endroit, puis
                  cliquez sur « Position du lecteur ». Laissez « À » vide pour
                  aller jusqu&apos;à la fin.
                </p>
                {selection.error ? (
                  <p className="text-sm text-red-700">{selection.error}</p>
                ) : (
                  selection.range && (
                    <p className="text-sm text-brand-800">
                      Passage de {formatTime(selection.range.start)} à{" "}
                      {formatTime(selection.range.end)} : durée{" "}
                      {formatTime(selection.range.end - selection.range.start)},{" "}
                      {Math.ceil(
                        (selection.range.end - selection.range.start) /
                          CHUNK_SECONDS,
                      )}{" "}
                      extrait(s) de 2 minutes envoyé(s) à Google.
                    </p>
                  )
                )}
              </div>
            )}
          </fieldset>
        )}

        {pdfMode && (
          <fieldset
            disabled={busy}
            className="space-y-3 rounded-2xl border border-gold-200 bg-paper px-4 py-3"
          >
            <legend className="px-1 text-sm font-medium text-stone-700">
              Pages à vocaliser
            </legend>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-stone-800">
              {(
                [
                  [true, "Tout le document"],
                  [false, "Certaines pages seulement"],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={label}
                  className="flex cursor-pointer items-center gap-2"
                >
                  <input
                    type="radio"
                    name="pages"
                    checked={wholePdf === value}
                    onChange={() => setWholePdf(value)}
                    style={{ accentColor: "#145433" }}
                  />
                  {label}
                  {value && pdfPageCount !== null && (
                    <span className="text-sm text-stone-500">
                      ({pdfPageCount} pages)
                    </span>
                  )}
                </label>
              ))}
            </div>
            {!wholePdf && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  {(
                    [
                      ["De la page", pageFrom, setPageFrom, "1"],
                      ["à la page", pageTo, setPageTo, pageFrom.trim() || "…"],
                    ] as const
                  ).map(([label, value, setValue, placeholder]) => (
                    <label key={label} className="flex items-center gap-2">
                      <span className="font-medium text-stone-800">
                        {label}
                      </span>
                      <input
                        value={value}
                        onChange={(event) => setValue(event.target.value)}
                        placeholder={placeholder}
                        inputMode="numeric"
                        dir="ltr"
                        className="w-20 rounded-lg border border-stone-300 bg-white px-2 py-1 font-mono"
                      />
                    </label>
                  ))}
                </div>
                <p className="text-sm text-stone-600">
                  Utilisez les numéros de page de votre lecteur PDF (la 1re page
                  du fichier est la page 1). Laissez « à la page » vide pour une
                  seule page.
                </p>
                {pageSelection.error ? (
                  <p className="text-sm text-red-700">{pageSelection.error}</p>
                ) : (
                  pageSelection.range && (
                    <p className="text-sm text-brand-800">
                      {pageSelection.range.first === pageSelection.range.last
                        ? `Page ${pageSelection.range.first} seulement`
                        : `Pages ${pageSelection.range.first} à ${pageSelection.range.last}`}{" "}
                      :{" "}
                      {pageSelection.range.last - pageSelection.range.first + 1}{" "}
                      page(s) envoyée(s) à Google.
                    </p>
                  )
                )}
              </div>
            )}
          </fieldset>
        )}

        <fieldset className="rounded-2xl border border-gold-200 bg-paper px-4 py-3">
          <legend className="px-1 text-sm font-medium text-stone-700">
            Version
          </legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(
              [
                ["normale", "Normale", "Meilleure qualité des harakat."],
                [
                  "legere",
                  "Légère",
                  "Plus rapide, limite gratuite séparée, harakat moins précises.",
                ],
              ] as const
            ).map(([value, label, help]) => (
              <label
                key={value}
                className={`flex cursor-pointer gap-2 rounded-lg border px-3 py-2 ${
                  version === value
                    ? "border-brand-600 bg-brand-50"
                    : "border-stone-200"
                }`}
              >
                <input
                  type="radio"
                  style={{ accentColor: "#145433" }}
                  name="version"
                  checked={version === value}
                  onChange={() => chooseVersion(value)}
                  className="mt-1"
                />
                <span>
                  <span className="block font-medium text-stone-900">
                    {label}
                  </span>
                  <span className="block text-sm text-stone-600">{help}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <button
          type="submit"
          disabled={!canStart || busy}
          className="w-full rounded-2xl bg-brand-700 px-6 py-3.5 text-lg font-medium text-white shadow-md shadow-brand-900/20 transition hover:bg-brand-800 disabled:cursor-not-allowed disabled:bg-stone-300 disabled:shadow-none"
        >
          {subMode
            ? "Nettoyer les sous-titres"
            : vocalizeOnly
              ? "Ajouter les harakat"
              : "Transcrire"}
        </button>
      </form>

      {/* Avant le texte : lecteur sous la zone de dépôt (dans le formulaire ci-dessus).
          Avec le texte, sur ordinateur : texte à gauche, lecteur à droite (toujours visible).
          Sur téléphone : lecteur au-dessus du texte. */}
      <div
        className={
          sideBySide
            ? "mt-6 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start lg:gap-8 print:block"
            : "mx-auto max-w-3xl"
        }
      >
        {sideBySide && (
          <div className="no-print sticky top-0 z-10 -mx-2 bg-white px-2 py-2 lg:order-2 lg:top-4 lg:mx-0 lg:px-0">
            {renderPlayer()}
            {resultInfo?.playable && (
              <label className="mt-2 flex cursor-pointer items-start gap-2 text-sm text-stone-700">
                <input
                  type="checkbox"
                  checked={karaoke}
                  onChange={(event) => setKaraoke(event.target.checked)}
                  className="mt-1"
                  style={{ accentColor: "#145433" }}
                />
                <span>
                  <span className="rounded bg-[#f8dd8a] px-1 font-medium text-brand-900">
                    Karaoké
                  </span>{" "}
                  : surligner le mot prononcé pendant l&apos;écoute
                  <span className="block text-xs text-stone-500">
                    Position estimée d&apos;après les pauses de la voix : léger
                    décalage possible.
                  </span>
                </span>
              </label>
            )}
          </div>
        )}

        <div className="min-w-0 lg:order-1">
          {/* Messages de progression : seulement dans l'onglet du travail en cours. */}
          {resultSource === source && (
            <div className="no-print">
              {status.step === "preparing" && (
                <p className="mt-6 text-stone-700">
                  Préparation du fichier…
                  <button
                    type="button"
                    onClick={stopWork}
                    className="ml-2 rounded-lg border border-red-300 bg-white px-3 py-1 text-sm text-red-700 hover:bg-red-50"
                  >
                    ■ Arrêter
                  </button>
                </p>
              )}
              {status.step === "transcribing" && (
                <p className="mt-6 text-stone-700">
                  {status.waiting === "limite" &&
                    `Limite gratuite de Google atteinte : nouvel essai dans ${RETRY_SECONDS} secondes…`}
                  {status.waiting === "surcharge" &&
                    `Google est momentanément surchargé : nouvel essai dans ${RETRY_SECONDS} secondes…`}
                  {status.waiting === null &&
                    (subMode
                      ? `Nettoyage des sous-titres… partie ${status.part} sur ${status.total}`
                      : textMode
                        ? `Ajout des harakat… partie ${status.part} sur ${status.total}`
                        : pdfMode
                          ? `Lecture du PDF… ${sectionLabels[status.part - 1] ?? ""} (partie ${status.part} sur ${status.total})`
                          : `Transcription en cours… partie ${status.part} sur ${status.total}`)}
                  {status.waiting !== null && version === "normale" && (
                    <button
                      type="button"
                      onClick={() => chooseVersion("legere")}
                      className="ml-2 rounded-lg border border-stone-300 bg-white px-3 py-1 text-sm text-stone-800 hover:border-brand-500"
                    >
                      Passer en version légère
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={stopWork}
                    className="ml-2 rounded-lg border border-red-300 bg-white px-3 py-1 text-sm text-red-700 hover:bg-red-50"
                  >
                    ■ Arrêter
                  </button>
                </p>
              )}
              {status.step === "stopped" && (
                <div className="mt-6 rounded-lg border border-stone-300 bg-stone-50 px-4 py-3 text-stone-800">
                  <p>
                    {subMode
                      ? "Nettoyage arrêté"
                      : textMode || pdfMode
                        ? "Ajout des harakat arrêté"
                        : "Transcription arrêtée"}{" "}
                    : {status.done} partie(s) sur {status.total} terminée(s).
                    {status.done > 0 &&
                      " Le texte déjà obtenu est gardé ci-dessous."}
                  </p>
                  {status.done < status.total && status.total > 0 && (
                    <button
                      type="button"
                      onClick={resume}
                      className="mt-3 rounded-lg bg-brand-700 px-4 py-2 font-medium text-white hover:bg-brand-800"
                    >
                      Reprendre
                    </button>
                  )}
                </div>
              )}
              {status.step === "error" && (
                <div className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-red-800">
                  <p>{status.message}</p>
                  {status.canResume && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={resume}
                        className="rounded-lg bg-red-700 px-4 py-2 font-medium text-white hover:bg-red-800"
                      >
                        Reprendre
                      </button>
                      {version === "normale" && (
                        <button
                          type="button"
                          onClick={() => {
                            chooseVersion("legere");
                            resume();
                          }}
                          className="rounded-lg border border-red-300 bg-white px-4 py-2 font-medium text-red-800 hover:bg-red-50"
                        >
                          Reprendre en version légère
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {transcript && (
            <div id="document" className="mt-8">
              {subMode ? (
                <>
                  <input
                    dir="auto"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="Titre du document"
                    aria-label="Titre du document (modifiable)"
                    title="Cliquez pour modifier le titre"
                    className="no-print w-full rounded-lg border border-dashed border-stone-300 bg-transparent px-2 py-1 text-2xl font-semibold text-stone-900 hover:border-gold-400 focus:border-brand-500 focus:outline-none"
                  />
                  <h1
                    dir="auto"
                    className="hidden text-2xl font-semibold print:block"
                  >
                    {title}
                  </h1>
                </>
              ) : (
                <h2 className="text-xl font-semibold text-stone-900">
                  {resultVocalizeOnly
                    ? `Texte avec harakat${pagesLabel}`
                    : `Transcription${rangeLabel}`}
                </h2>
              )}
              {source === "fichier" && resultInfo && (
                <p className="mt-1 text-sm text-stone-500">
                  <bdi>{resultInfo.fileName}</bdi>
                </p>
              )}
              <p className="mt-1 text-sm text-amber-700">
                Texte non relu : il peut contenir des erreurs de transcription
                ou de harakat.
              </p>
              {deleted && (
                <p
                  role="status"
                  className="no-print fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-md flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-300 bg-white px-4 py-3 text-sm text-stone-800 shadow-lg"
                >
                  <span>
                    Mot supprimé :{" "}
                    <bdi className="font-arabic text-lg">{deleted.word}</bdi>
                  </span>
                  <span className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setParts(deleted.parts);
                        setEditing(null);
                        setDeleted(null);
                      }}
                      className="rounded bg-brand-700 px-3 py-1 text-white hover:bg-brand-800"
                    >
                      Rétablir
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleted(null)}
                      aria-label="Fermer"
                      className="px-2 py-1 text-stone-500"
                    >
                      ✕
                    </button>
                  </span>
                </p>
              )}
              {subMode && subReport && subReport.before > 0 && (
                <p className="no-print mt-3 rounded-lg border border-brand-100 bg-brand-50 px-4 py-2 text-sm text-brand-900">
                  Contrôle des mots : {subReport.before.toLocaleString("fr-FR")}{" "}
                  mots dans les sous-titres nettoyés,{" "}
                  {subReport.after.toLocaleString("fr-FR")} dans le texte
                  {subReport.fillers + subReport.repetitions > 0 &&
                    ` (${subReport.fillers} hésitation(s) et ${subReport.repetitions} répétition(s) retirées)`}
                  {subReport.removed > 0 &&
                    `, ${subReport.removed} autre(s) mot(s) d'écart`}
                  .
                  {subReport.duplicates > 0 &&
                    ` ${subReport.duplicates.toLocaleString("fr-FR")} mots répétés par les sous-titres automatiques ont été retirés.`}
                </p>
              )}
              {unvocalized > 0 && (
                <p className="no-print mt-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
                  ⚠ {unvocalized} bloc(s) sont affichés sans harakat : l&apos;IA
                  avait changé des mots en les vocalisant, ils ont donc été
                  gardés tels qu&apos;écrits dans le PDF.
                </p>
              )}
              {subMode && subReport && subReport.refused > 0 && (
                <p className="no-print mt-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
                  ⚠ {subReport.refused} passage(s) n&apos;ont pas été mis en
                  forme par l&apos;IA, car elle avait modifié des mots du
                  conférencier : ils sont gardés tels quels, sans ponctuation
                  ajoutée.
                </p>
              )}
              {subMode && subReport && subReport.harakatFailed > 0 && (
                <p className="no-print mt-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
                  ⚠ Les harakat n&apos;ont pas pu être ajoutées sur{" "}
                  {subReport.harakatFailed} passage(s) : ils restent sans
                  harakat.
                </p>
              )}
              {check.step === "checking" && (
                <p className="no-print mt-3 text-sm text-stone-700">
                  Relecture de l&apos;orthographe et des harakat en cours…
                </p>
              )}
              {check.step === "done" &&
                check.found === 0 &&
                doubtCount === 0 && (
                  <p className="no-print mt-3 text-sm text-brand-700">
                    Relecture terminée : aucun mot signalé (une relecture
                    humaine reste conseillée).
                  </p>
                )}
              {check.step === "error" && (
                <div className="no-print mt-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
                  {check.message}{" "}
                  <button
                    type="button"
                    onClick={() => proofread(parts)}
                    className="ml-1 font-medium underline"
                  >
                    Relancer la relecture
                  </button>
                </div>
              )}
              {doubtCount > 0 && (
                <p className="hidden text-sm text-red-600 print:block">
                  En rouge : mots dont l&apos;orthographe ou les harakat sont à
                  vérifier.
                </p>
              )}
              {doubtCount > 0 && (
                <p className="no-print mt-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
                  {doubtCount === 1
                    ? "1 mot à vérifier est en rouge"
                    : `${doubtCount} mots à vérifier sont en rouge`}{" "}
                  : cliquez dessus pour choisir un mot proposé ou écrire votre
                  correction. Ils restent en rouge dans le PDF et le Word tant
                  qu&apos;ils ne sont pas vérifiés. Les mots corrigés sont
                  soulignés en vert : cliquez dessus pour les modifier à
                  nouveau.
                </p>
              )}
              {hasQuran && (
                <p className="mt-3 rounded-lg border border-gold-200 bg-gold-100/50 px-4 py-2 text-sm text-stone-800">
                  Les versets du Coran reconnus sont remplacés par le texte
                  officiel (Tanzil), sur fond doré, avec leur référence.
                  <span className="no-print">
                    {" "}
                    Cliquez sur un verset pour annuler le remplacement si ce
                    n&apos;est pas un verset.
                  </span>
                </p>
              )}
              <div className="no-print mt-4 inline-flex rounded-lg border border-stone-300 p-1">
                {[true, false].map((value) => (
                  <button
                    key={String(value)}
                    type="button"
                    onClick={() => setWithHarakat(value)}
                    className={`rounded-md px-4 py-1.5 text-sm font-medium ${
                      withHarakat === value
                        ? "bg-brand-700 text-white"
                        : "text-stone-700 hover:bg-stone-100"
                    }`}
                  >
                    {value ? "Avec harakat" : "Sans harakat"}
                  </button>
                ))}
              </div>
              {subMode &&
                (status.step === "done" || status.step === "stopped") &&
                freeEdit === null && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(null);
                      setOpenQuran(null);
                      setFreeEdit(
                        parts
                          .filter((text) => text.trim() !== "")
                          .map(toEditable)
                          .join("\n\n"),
                      );
                    }}
                    className="no-print mt-4 ml-2 rounded-lg border border-stone-300 bg-white px-4 py-1.5 text-sm font-medium text-stone-800 hover:border-brand-500"
                  >
                    ✎ Modifier le texte
                  </button>
                )}
              {freeEdit !== null ? (
                <div className="no-print mt-4 space-y-2">
                  <p className="text-sm text-stone-600">
                    Un paragraphe par bloc. « ## » au début d&apos;une ligne :
                    intertitre. « [4:05] » : repère de temps. Les versets
                    laissés tels quels restent reconnus.
                  </p>
                  <textarea
                    dir="auto"
                    value={freeEdit}
                    onChange={(event) => setFreeEdit(event.target.value)}
                    rows={20}
                    className="font-arabic block w-full rounded-2xl border-2 border-gold-400 bg-paper px-5 py-4 text-xl leading-loose text-stone-900 focus:border-brand-500 focus:outline-none"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setParts([fromEditable(freeEdit, parts.join("\n"))]);
                        setSectionLabels([""]);
                        setLiteParts([]);
                        setFreeEdit(null);
                      }}
                      className="rounded-lg bg-brand-700 px-4 py-2 font-medium text-white hover:bg-brand-800"
                    >
                      Enregistrer les modifications
                    </button>
                    <button
                      type="button"
                      onClick={() => setFreeEdit(null)}
                      className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-stone-700"
                    >
                      Annuler
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-4 space-y-6 rounded-2xl border border-gold-200 bg-paper p-6 text-stone-900 shadow-inner sm:p-8">
                  {parts.map((text, index) =>
                    text.trim() === "" ? null : (
                      <div key={index} data-part={index}>
                        {resultVocalizeOnly ? (
                          // Inutile s'il n'y a qu'une partie, ou si Google a déjà indiqué chaque page.
                          sectionLabels[index] &&
                          !text.includes("— Page") && (
                            <span className="mb-2 inline-block rounded-md bg-stone-100 px-2 py-0.5 text-sm text-stone-700">
                              {sectionLabels[index]}
                            </span>
                          )
                        ) : !resultInfo?.playable || !showPlayer ? (
                          // Texte rouvert depuis l'historique : pas de lecteur, minutage simple.
                          sectionLabels[index] && (
                            <span className="mb-2 inline-block rounded-md bg-stone-100 px-2 py-0.5 font-mono text-sm text-stone-700">
                              {sectionLabels[index]}
                            </span>
                          )
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              playFrom(
                                (transcribedRange?.start ?? 0) +
                                  index * CHUNK_SECONDS,
                              )
                            }
                            title="Écouter à partir de ce moment"
                            className="mb-2 rounded-md bg-brand-50 px-2 py-0.5 font-mono text-sm text-brand-800 hover:bg-brand-100"
                          >
                            ▶ {sectionLabels[index]}
                          </button>
                        )}
                        {liteParts[index] && (
                          <span className="no-print ml-2 text-xs text-amber-700">
                            Fait en version légère : vérifiez bien les harakat.
                          </span>
                        )}
                        <Lines
                          text={text}
                          show={shown}
                          renderMark={renderMark(index)}
                          renderQuran={renderQuran(index)}
                          renderWord={renderWord(index)}
                          spacious={!textMode}
                        />
                      </div>
                    ),
                  )}
                </div>
              )}

              {translation && (
                <section className="mt-8">
                  <h2 className="text-xl font-semibold text-stone-900">
                    Traduction ({translation.label})
                  </h2>
                  <div className="mt-4 rounded-2xl border border-gold-200 bg-paper p-6 text-stone-900 shadow-inner sm:p-8">
                    <Lines text={translation.text} show={shown} />
                  </div>
                </section>
              )}
            </div>
          )}

          {(status.step === "done" || status.step === "stopped") &&
            transcript && (
              <div className="no-print mt-8 space-y-4">
                <div>
                  <p className="font-medium text-stone-900">Traduire en :</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {TRANSLATIONS.map(({ code, label }) => (
                      <button
                        key={code}
                        type="button"
                        disabled={translating}
                        onClick={() => handleTranslate(code, label)}
                        className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-stone-800 hover:border-brand-500 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {translating && (
                    <p className="mt-2 text-stone-700">Traduction en cours…</p>
                  )}
                  {translationError && (
                    <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-red-800">
                      {translationError}
                    </p>
                  )}
                </div>

                <div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={handlePdfDownload}
                      disabled={pdfState.step === "making"}
                      className="rounded-2xl bg-brand-700 px-6 py-3 font-medium text-white shadow-md shadow-brand-900/20 transition hover:bg-brand-800 disabled:cursor-wait disabled:opacity-70"
                    >
                      {pdfState.step === "making"
                        ? "Création du PDF…"
                        : "Télécharger en PDF"}
                    </button>
                    <button
                      type="button"
                      onClick={handleWordDownload}
                      className="rounded-2xl bg-gold-700 px-6 py-3 font-medium text-white shadow-md shadow-gold-700/20 transition hover:bg-gold-500"
                    >
                      Télécharger en Word
                    </button>
                  </div>
                  <p className="mt-2 text-sm text-stone-500">
                    PDF : prêt à lire et à imprimer (quelques secondes de
                    fabrication). Word : peut être modifié.
                  </p>
                  {pdfState.step === "error" && (
                    <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-red-800">
                      Le PDF n&apos;a pas pu être créé. Réessayez dans un
                      instant, ou{" "}
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="font-medium underline"
                      >
                        imprimez depuis le navigateur
                      </button>{" "}
                      (choisissez « Enregistrer au format PDF »).
                    </p>
                  )}
                  {wordError && (
                    <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-red-800">
                      {wordError}
                    </p>
                  )}
                </div>
              </div>
            )}
        </div>
      </div>
    </div>
  );
}
