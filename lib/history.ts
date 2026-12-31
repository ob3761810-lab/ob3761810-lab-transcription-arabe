// Historique des textes, gardé UNIQUEMENT dans le navigateur de l'utilisateur (IndexedDB) :
// rien n'est envoyé ni conservé sur le serveur. Il survit à l'arrêt de l'appareil, mais pas à
// l'effacement des données du navigateur : d'où l'export (fichier .json) et l'import.
// Aucune bibliothèque : IndexedDB est intégré à tous les navigateurs.

import type { Issue } from "@/lib/gemini";
import type { PageRange } from "@/lib/pdf";

export type HistorySource = "fichier" | "texte" | "soustitres";

// Tout ce qu'il faut pour réafficher un texte exactement comme il était (corrections, versets,
// mots en rouge avec leurs propositions, titres des parties, traduction).
export type HistoryEntry = {
  id: string;
  createdAt: number;
  updatedAt: number;
  name: string; // nom affiché dans l'historique (modifiable)
  autoName?: boolean; // nom proposé automatiquement (suit le texte tant qu'il n'est pas renommé)
  source: HistorySource; // onglet d'origine
  kind: "media" | "pdf" | "texte" | "soustitres";
  fileName: string; // fichier d'origine (« Texte collé » pour un texte)
  complete: boolean; // false : travail arrêté avant la fin
  parts: string[];
  sectionLabels: string[];
  liteParts: boolean[];
  suggestions: Record<string, Issue>;
  checkFound: number | null; // relecture : nombre de mots signalés (null : pas de relecture)
  title: string; // titre du document (sous-titres)
  transcribedRange: { start: number; end: number } | null;
  vocalizedPages: PageRange | null;
  subReport: unknown;
  unvocalized: number;
  translation: { label: string; text: string } | null;
};

const DB_NAME = "harakat-nass";
const STORE = "historique";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Historique indisponible dans ce navigateur"));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Une opération sur l'historique, dans une transaction.
async function withStore<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () =>
        resolve(request ? request.result : undefined);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

// Demande au navigateur de garder ces données en priorité (pas d'effacement si l'espace manque).
export function askPersistentStorage() {
  try {
    navigator.storage?.persist?.().catch(() => {});
  } catch {
    // Navigateur ancien : sans importance.
  }
}

// Tous les textes, du plus récent au plus ancien.
export async function listEntries(): Promise<HistoryEntry[]> {
  const entries =
    (await withStore<HistoryEntry[]>("readonly", (store) => store.getAll())) ??
    [];
  return entries.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveEntry(entry: HistoryEntry): Promise<void> {
  await withStore("readwrite", (store) => store.put(entry));
}

export async function deleteEntry(id: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(id));
}

export async function clearEntries(): Promise<void> {
  await withStore("readwrite", (store) => store.clear());
}

export function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// ---------- Recherche ----------

// Forme simple pour chercher : sans harakat, sans marques internes, minuscules,
// alif/hamza/ta marbuta/alif maqsura unifiés (« الصلاة » trouve « الصَّلَاةُ »).
export function searchKey(value: string): string {
  return value
    .replace(/⟪[a-z]+\|[^|]*\|([^|]*)\|([^⟫]*)⟫/g, " $1 $2 ")
    .replace(/[⟦⟧⟨⟩⟪⟫|]/g, " ")
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function matches(entry: HistoryEntry, query: string): boolean {
  const words = searchKey(query).trim().split(" ").filter(Boolean);
  if (words.length === 0) return true;
  const haystack = searchKey(
    `${entry.name} ${entry.fileName} ${entry.parts.join(" ")}`,
  );
  return words.every((word) => haystack.includes(word));
}

// ---------- Export et import (copie de sécurité) ----------

const EXPORT_APP = "Harakat Nass";

export function exportFile(entries: HistoryEntry[]): Blob {
  const data = {
    app: EXPORT_APP,
    format: 1,
    exportedAt: new Date().toISOString(),
    entries,
  };
  return new Blob([JSON.stringify(data, null, 1)], {
    type: "application/json",
  });
}

// Vérifie un texte lu dans un fichier d'export : champs indispensables présents et du bon type.
function validEntry(value: unknown): value is HistoryEntry {
  const entry = value as Partial<HistoryEntry> | null;
  return (
    !!entry &&
    typeof entry.id === "string" &&
    typeof entry.name === "string" &&
    typeof entry.updatedAt === "number" &&
    Array.isArray(entry.parts) &&
    entry.parts.every((part) => typeof part === "string") &&
    ["fichier", "texte", "soustitres"].includes(entry.source as string) &&
    ["media", "pdf", "texte", "soustitres"].includes(entry.kind as string)
  );
}

// Lit un fichier d'export. Renvoie les textes valides (les autres sont ignorés).
export function readExport(json: string): HistoryEntry[] {
  const data = JSON.parse(json) as { app?: unknown; entries?: unknown };
  if (data?.app !== EXPORT_APP || !Array.isArray(data.entries)) {
    throw new Error("Ce fichier n'est pas un historique Harakat Nass");
  }
  return data.entries.filter(validEntry).map((entry) => ({
    ...entry,
    createdAt:
      typeof entry.createdAt === "number" ? entry.createdAt : entry.updatedAt,
    fileName: typeof entry.fileName === "string" ? entry.fileName : "",
    complete: entry.complete !== false,
    sectionLabels: Array.isArray(entry.sectionLabels)
      ? entry.sectionLabels
      : [],
    liteParts: Array.isArray(entry.liteParts) ? entry.liteParts : [],
    suggestions:
      entry.suggestions && typeof entry.suggestions === "object"
        ? entry.suggestions
        : {},
    checkFound: typeof entry.checkFound === "number" ? entry.checkFound : null,
    title: typeof entry.title === "string" ? entry.title : "",
    transcribedRange: entry.transcribedRange ?? null,
    vocalizedPages: entry.vocalizedPages ?? null,
    subReport: entry.subReport ?? null,
    unvocalized: typeof entry.unvocalized === "number" ? entry.unvocalized : 0,
    translation: entry.translation ?? null,
  }));
}

// Ajoute les textes importés : un texte déjà présent (même identifiant) n'est remplacé que si la
// version importée est plus récente. Renvoie le nombre de textes ajoutés ou mis à jour.
export async function importEntries(imported: HistoryEntry[]): Promise<number> {
  const current = new Map(
    (await listEntries()).map((entry) => [entry.id, entry]),
  );
  let count = 0;
  for (const entry of imported) {
    const existing = current.get(entry.id);
    if (existing && existing.updatedAt >= entry.updatedAt) continue;
    await saveEntry(entry);
    count++;
  }
  return count;
}
