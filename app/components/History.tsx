"use client";

// Écran « Historique » : textes gardés dans ce navigateur (voir lib/history.ts).
// Rouvrir, renommer, supprimer, rechercher ; exporter tout l'historique dans un fichier
// (copie de sécurité) et le réimporter.

import { useRef, useState } from "react";
import { matches, type HistoryEntry } from "@/lib/history";

const KIND_LABELS: Record<HistoryEntry["kind"], string> = {
  media: "Audio / vidéo",
  pdf: "PDF",
  texte: "Texte collé",
  soustitres: "Sous-titres",
};

const DATE = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "medium",
  timeStyle: "short",
});

// Début du texte, sans marques internes, pour aperçu.
function preview(entry: HistoryEntry): string {
  const text = entry.parts
    .join(" ")
    .replace(/⟪[a-z]+\|[^|]*\|([^|]*)\|[^⟫]*⟫/g, " $1 ")
    .replace(/^(##|@@|\^\^) /gm, "")
    .replace(/— Page \d+ —/g, " ")
    .replace(/[⟦⟧⟨⟩‖|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

export default function History({
  entries,
  available,
  currentId,
  onOpen,
  onRename,
  onDelete,
  onClear,
  onExport,
  onImport,
  onClose,
}: {
  entries: HistoryEntry[];
  available: boolean;
  currentId: string | null;
  onOpen: (entry: HistoryEntry) => void;
  onRename: (entry: HistoryEntry, name: string) => void;
  onDelete: (entry: HistoryEntry) => void;
  onClear: () => void;
  onExport: () => void;
  onImport: (file: File) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [confirm, setConfirm] = useState<{ id: string } | "all" | null>(null);
  const importInput = useRef<HTMLInputElement | null>(null);
  const shown = entries.filter((entry) => matches(entry, query));

  return (
    <section
      className="no-print mx-auto max-w-3xl space-y-4"
      aria-label="Historique"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-stone-900">Historique</h2>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm text-stone-700 hover:bg-stone-100"
        >
          ← Retour
        </button>
      </div>
      <p className="text-sm text-stone-600">
        Vos textes sont gardés{" "}
        <strong>dans ce navigateur, sur cet appareil</strong> (rien n&apos;est
        envoyé sur Internet). Ils restent après l&apos;arrêt de l&apos;appareil,
        mais disparaissent si vous effacez les données du navigateur : pensez à
        « Exporter tout l&apos;historique » de temps en temps.
      </p>

      {!available ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800">
          L&apos;historique n&apos;est pas disponible dans ce navigateur
          (navigation privée ?).
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onExport}
              disabled={entries.length === 0}
              className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-800 disabled:bg-stone-300"
            >
              ⬇ Exporter tout l&apos;historique
            </button>
            <button
              type="button"
              onClick={() => importInput.current?.click()}
              className="rounded-lg border border-brand-700 px-4 py-2 text-sm font-medium text-brand-800 hover:bg-brand-50"
            >
              ⬆ Importer un historique
            </button>
            <input
              ref={importInput}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(event) => {
                const chosen = event.target.files?.[0];
                if (chosen) onImport(chosen);
                event.target.value = "";
              }}
            />
          </div>

          {entries.length > 0 && (
            <input
              type="search"
              dir="auto"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Rechercher un titre ou un mot"
              aria-label="Rechercher dans l'historique"
              className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2"
            />
          )}

          {entries.length === 0 ? (
            <p className="rounded-lg border border-stone-200 bg-stone-50 px-4 py-6 text-center text-stone-600">
              Aucun texte pour l&apos;instant. Chaque texte transcrit ou
              vocalisé est ajouté ici automatiquement, avec vos corrections.
            </p>
          ) : shown.length === 0 ? (
            <p className="text-stone-600">
              Aucun texte ne correspond à « {query} ».
            </p>
          ) : (
            <ul className="space-y-3">
              {shown.map((entry) => (
                <li
                  key={entry.id}
                  className={`rounded-xl border bg-paper px-4 py-3 ${
                    entry.id === currentId
                      ? "border-brand-500"
                      : "border-gold-200"
                  }`}
                >
                  {renaming?.id === entry.id ? (
                    <form
                      className="flex flex-wrap gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (renaming.name.trim())
                          onRename(entry, renaming.name.trim());
                        setRenaming(null);
                      }}
                    >
                      <input
                        autoFocus
                        dir="auto"
                        value={renaming.name}
                        onChange={(event) =>
                          setRenaming({
                            id: entry.id,
                            name: event.target.value,
                          })
                        }
                        aria-label="Nouveau nom"
                        className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-white px-2 py-1"
                      />
                      <button
                        type="submit"
                        className="rounded-lg bg-brand-700 px-3 py-1 text-sm text-white"
                      >
                        Enregistrer
                      </button>
                      <button
                        type="button"
                        onClick={() => setRenaming(null)}
                        className="px-2 py-1 text-sm text-stone-500"
                      >
                        Annuler
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpen(entry)}
                      className="w-full text-left"
                      title="Ouvrir ce texte"
                    >
                      <span
                        dir="auto"
                        className="block font-semibold text-stone-900 hover:text-brand-800"
                      >
                        {entry.name}
                      </span>
                      <span className="mt-0.5 block text-xs text-stone-500">
                        {KIND_LABELS[entry.kind]}
                        {entry.fileName && entry.kind !== "texte" && (
                          <>
                            {" · "}
                            <bdi>{entry.fileName}</bdi>
                          </>
                        )}
                        {" · "}
                        {DATE.format(entry.updatedAt)}
                        {!entry.complete && (
                          <span className="text-amber-700">
                            {" "}
                            · arrêté avant la fin
                          </span>
                        )}
                        {entry.id === currentId && (
                          <span className="text-brand-700"> · ouvert</span>
                        )}
                      </span>
                      <span
                        dir="rtl"
                        className="mt-1 block font-arabic text-lg leading-relaxed text-stone-700"
                      >
                        {preview(entry)}
                      </span>
                    </button>
                  )}

                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    <button
                      type="button"
                      onClick={() => onOpen(entry)}
                      className="font-medium text-brand-800 hover:underline"
                    >
                      Ouvrir
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setRenaming({ id: entry.id, name: entry.name })
                      }
                      className="text-stone-700 hover:underline"
                    >
                      Renommer
                    </button>
                    {typeof confirm === "object" && confirm?.id === entry.id ? (
                      <span className="flex items-center gap-2">
                        <span className="text-red-700">
                          Supprimer ce texte ?
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            onDelete(entry);
                            setConfirm(null);
                          }}
                          className="rounded bg-red-700 px-2 py-0.5 text-white"
                        >
                          Oui, supprimer
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirm(null)}
                          className="text-stone-500"
                        >
                          Non
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirm({ id: entry.id })}
                        className="text-red-700 hover:underline"
                      >
                        Supprimer
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {entries.length > 0 && (
            <div className="border-t border-stone-200 pt-3 text-sm">
              {confirm === "all" ? (
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-red-700">
                    Effacer les {entries.length} texte(s) de l&apos;historique ?
                    Exportez-le d&apos;abord si vous voulez en garder une copie.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClear();
                      setConfirm(null);
                    }}
                    className="rounded bg-red-700 px-2 py-0.5 text-white"
                  >
                    Oui, tout effacer
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirm(null)}
                    className="text-stone-500"
                  >
                    Non
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirm("all")}
                  className="text-red-700 hover:underline"
                >
                  Tout effacer
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
