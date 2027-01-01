# Projet : application de transcription arabe vocalisée (version simple)

## Contexte
Je ne suis pas développeur. Explique simplement ce que tu fais, en français, avant chaque changement important.
Je veux une application simple, clé en main et gratuite. Pas de réglages compliqués.

## Ce que fait l'application (rien d'autre sans me demander)
1. Je dépose un fichier audio ou vidéo depuis mon ordinateur ou mon téléphone, ou un PDF (texte ou scan)
   pour y ajouter les harakat, ou je colle un texte arabe (onglet « Coller un texte »). Pour un texte collé,
   les harakat déjà écrites sont gardées : seules les manquantes sont ajoutées.
2. L'application le transcrit (arabe, français, anglais, y compris mélangés), en texte continu organisé en
   paragraphes : jamais de retour à la ligne au milieu d'une phrase (`toParagraphs` dans `lib/text.ts`,
   sans changer les mots) ; une phrase coupée entre deux extraits de 2 minutes est recollée avant le
   repère de temps (`joinCutSentence`).
3. Les harakat sont ajoutées sur l'arabe, avec un interrupteur « Avec harakat / Sans harakat ».
4. Je peux traduire le texte (français, anglais, arabe).
5. Je peux télécharger le texte en PDF (vrai PDF fabriqué par le serveur : titre, pagination, aucun
   élément d'interface) ou en Word (modifiable).
6. Je peux écouter ou regarder le fichier dans la page, avec un minutage cliquable toutes les 2 minutes.
   Avant la transcription : lecteur juste sous la zone de dépôt. Ensuite, sur ordinateur : texte à gauche,
   lecteur à droite (toujours visible) ; sur téléphone : lecteur au-dessus. La lecture continue au déplacement.
   Partie à transcrire : « Tout le fichier » (par défaut) ou « Une partie seulement », de … à … (heure tapée
   ou bouton « Position du lecteur ») ; seule cette partie est envoyée à Google ; le minutage, le titre du
   PDF et du Word gardent les vraies heures (« Transcription (12:00 – 25:30) »).
7. Les mots à vérifier sont en rouge : ceux dont l'IA doute pendant la transcription, et ceux repérés par
   une relecture automatique du texte (orthographe, harakat, accord), avec une correction proposée.
   Un clic ouvre une fenêtre : choisir un mot dans la liste proposée, écrire sa propre correction, ou confirmer.
   Les mots corrigés sont soulignés en vert et restent modifiables (faute de frappe, retour au mot d'origine).
   Non vérifiés, les mots restent en rouge dans le PDF et le Word.
   Tous les autres mots sont aussi cliquables, pour corriger une erreur que l'IA n'a pas signalée.
   Dans la fenêtre, un bouton « Proposer des corrections » demande à l'IA quelques mots possibles
   (seulement sur clic, pour économiser la limite gratuite).
   Mot ajouté par erreur : bouton « Supprimer ce mot » dans la même fenêtre (mot ordinaire, rouge ou
   vert). Le mot part avec un seul espace (`removeRange`, `removeMark` dans `lib/text.ts`), à l'écran,
   dans le PDF et le Word. Un bandeau « Mot supprimé : … — Rétablir » permet d'annuler la dernière
   suppression ; il disparaît dès qu'un autre mot est corrigé (pour ne jamais effacer une correction).
8. Les versets du Coran reconnus dans le texte de l'IA sont remplacés par le texte officiel (Tanzil),
   entre ﴿ ﴾, sur fond doré, avec leur référence (sourate et verset). Un clic permet d'annuler le
   remplacement (fausse détection) ou de le rétablir. Le PDF et le Word contiennent le texte officiel
   et la référence. Les versets officiels ne sont jamais relus ni marqués en rouge par l'IA.
   Hadiths : pas de remplacement pour l'instant.
9. Onglet « Sous-titres » : j'importe des sous-titres (.srt, .vtt, .txt, Word .docx, transcription YouTube
   copiée avec horaires) ou je les colle (pas de PDF, choix volontaire ; ancien .doc refusé avec un message), et j'obtiens un texte propre (arabe, français ou mélangé) :
   - sans IA : horaires, numéros, balises, en-têtes et doublons supprimés, lignes recollées ;
   - option « Mise en forme par l'IA » : hésitations retirées, ponctuation, paragraphes, intertitres rares.
     RÈGLE ABSOLUE : l'IA ne reformule, ne résume, ne traduit, ne complète et ne corrige jamais.
     Le code vérifie chaque morceau mot par mot ; s'il a été modifié, il est gardé sans mise en forme,
     avec un avertissement. Un contrôle du nombre de mots avant/après est affiché.
   - options : ajouter les harakat ; repères de temps (aucun, un par paragraphe, toutes les 5 minutes) ;
   - versets du Coran détectés ; titre modifiable ; bouton « Modifier le texte » (modification libre) ;
     export Word et PDF.

10. PDF de livre (texte ou scan) : la mise en page d'origine est gardée. Titres, paragraphes (un
    paragraphe reste un seul bloc), vers en deux hémistiches côte à côte (sadr à droite, ʿajuz à gauche,
    en gras), notes de bas de page. Numéros de page et traits décoratifs ignorés. Même mise en page à
    l'écran, dans le Word (tableau sans bordure pour les vers) et dans le PDF.
    Pages à vocaliser : « Tout le document » (par défaut) ou « Certaines pages seulement », de la page …
    à la page … (numéros du lecteur PDF, la 1re page du fichier = page 1 ; « à la page » vide = une seule
    page). Le nombre de pages est lu dans le navigateur. Seules ces pages sont envoyées à Google ; les
    repères « — Page N — » et le titre du PDF et du Word gardent les vrais numéros
    (« Texte avec harakat (pages 12 à 15) »).

11. Onglets séparés : le texte obtenu et les messages de progression ne s'affichent que dans l'onglet qui
    les a produits (`resultSource`) ; les autres onglets restent vides. En revenant dans l'onglet, on
    retrouve son texte, sauf si un nouveau travail a été lancé dans un autre onglet (il le remplace).
12. Bouton « Arrêter » pendant la préparation, la transcription, l'ajout des harakat ou le nettoyage des
    sous-titres : l'envoi en cours est coupé (`AbortController`), l'attente « Google saturé » aussi.
    Les parties déjà faites sont gardées ; message « … arrêté : N partie(s) sur T » avec « Reprendre ».
    Après un arrêt, le texte obtenu peut être traduit et téléchargé (PDF, Word).

13. Historique (bouton « 🕘 Historique » à côté des onglets), gardé UNIQUEMENT dans le navigateur
    (IndexedDB, `lib/history.ts`, écran `app/components/History.tsx`) : rien sur le serveur, la règle
    « aucun fichier utilisateur conservé » reste vraie. Chaque texte est enregistré tout seul à la fin
    du travail (ou à son arrêt), puis à chaque correction, suppression de mot, verset annulé,
    traduction ou titre changé. Rouvrir (dans son onglet, tel qu'il était ; sans lecteur pour un
    audio), renommer, supprimer, tout effacer, rechercher (avec ou sans harakat). « Exporter tout
    l'historique » (fichier .json) et « Importer un historique » pour la copie de sécurité. Le nom
    proposé suit le texte tant qu'il n'est pas renommé. L'historique est propre à chaque appareil et
    navigateur ; plus tard, si je le demande : version en ligne avec Supabase.

14. Karaoké (audio et vidéo) : pendant l'écoute, le mot prononcé est surligné en doré, et la page
    défile pour le garder visible ; interrupteur « Karaoké » sous le lecteur (allumé par défaut).
    Google ne donne pas l'heure des mots : elle est ESTIMÉE sans IA (`lib/karaoke.ts`) : moments de
    parole et silences repérés dans chaque extrait de 2 minutes (énergie du son), mots répartis sur
    la parole selon leur nombre de lettres (harakat non comptées). Mots à l'écran repérés par
    `data-k` (verset remplacé : un bloc, `data-k="q"`), parties par `data-part`. Dans la fenêtre de
    correction : « ▶ Écouter ce mot » (lecture une seconde avant le mot) et « 🎯 On entend ce mot
    maintenant : recaler le karaoké » (point de recalage = position du lecteur au clic, moins 0,3 s ;
    les mots de l'extrait sont répartis de part et d'autre, `Anchor` dans `lib/karaoke.ts`).
    Fin de phrase (ou verset) recollée à la partie précédente : ces mots restent comptés dans l'extrait
    où ils sont dits (`carries` : nombre de mots recollés, `countWordUnits` ; `chunkWords`).
    Mesuré sur un cours de synthèse vocale de 3 min, avec pauses et une phrase coupée à 2:00 :
    91 % des mots exacts, tous à un mot près (11 % avant la prise en compte des phrases recollées).
    Pas de karaoké pour un texte rouvert depuis l'historique (pas de fichier audio).

Interdit : télécharger la vidéo ou l'audio d'une plateforme (YouTube, Facebook, TikTok) pour le redonner à l'utilisateur.

## Choix techniques
- Next.js (TypeScript) + Tailwind, hébergé sur Vercel (offre gratuite), code sur GitHub.
- Intelligence artificielle : Google Gemini, offre gratuite (transcription, harakat, traduction).
  Tout passe par un seul fichier `lib/gemini.ts`. Seul réglage : la clé `GEMINI_API_KEY` sur Vercel.
- Deux versions au choix de l'utilisateur : « Normale » (gemini-flash-latest, par défaut) et « Légère »
  (gemini-flash-lite-latest). Jamais de bascule automatique : si la normale est saturée, la page attend
  et propose à l'utilisateur de passer en version légère.
- Le fichier est préparé dans le navigateur (`lib/audio.ts`) : son extrait, mono 16 kHz, découpé en
  extraits de 2 minutes (limite de 4,5 Mo par envoi sur Vercel). Aucun fichier n'est stocké.
- PDF déposé : découpé dans le navigateur en paquets de 3 pages (bibliothèque `pdf-lib`, `lib/pdf.ts`),
  seulement les pages choisies (`splitPdf(file, { first, last })`, `countPdfPages`).
  Pour chaque paquet, deux demandes à Gemini : 1. structure des pages en JSON imposé (`readPdfStructure` :
  titre, paragraphe, vers « sadr *** ʿajuz » dans un seul champ, note), texte recopié sans harakat
  ajoutées ; vers répétés par l'IA retirés, deux vers réunis séparés ; 2. harakat bloc par
  bloc (`vocalizeList`). Harakat remises MOT PAR MOT (`alignVocalized` dans `lib/document.ts`,
  alignement des mots dans l'ordre) : le nombre, l'ordre et le type des blocs ne changent jamais, même si
  l'IA réunit ou coupe des textes ; hamza, ta marbuta et ya ne comptent pas comme un changement ; un mot
  légèrement changé garde les lettres de l'auteur, en rouge ; un mot réuni/coupé par l'IA reste tel quel ;
  un bloc dont moins de la moitié des mots sont retrouvés reste sans harakat (avertissement).
  Même méthode pour les sous-titres (`/api/vocalize`). Aucun texte n'est jamais jeté :
  bloc mal rempli → paragraphe, moitiés de vers réunies, tatweel retiré. Vers rendu en double par l'IA
  (une moitié + le vers entier) ou d'un seul tenant : reconstruit sans doublon (`rebuildVerse`).
  Vers qui se suivent = un poème : encadré doré, hémistiches centrés dans leur colonne (écran, PDF, Word).
  Texte écrit une ligne par bloc :
  « ## titre », « @@ sadr ‖ ʿajuz », « ^^ note », « — Page N — ».
- Texte collé : découpé en morceaux d'environ 2 500 caractères (`splitText` dans `lib/text.ts`), envoyés
  un par un à Gemini (`vocalizeText`).
- PDF téléchargé : fabriqué par le serveur (`app/api/pdf`, page `lib/pdfHtml.ts`) avec Chrome pour serveur
  (`puppeteer-core` 25.11 + `@sparticuz/chromium` 153, mêmes versions de Chrome), police Amiri intégrée
  (`data/fonts`, licence OFL). Secours : impression du navigateur. En local : `CHROMIUM_PATH`.
- Word : bibliothèque `docx` (`lib/word.ts`), fichier créé dans le navigateur, arabe en droite-à-gauche.
- Versets : fichier officiel Tanzil « Simple » (`data/quran-simple.txt`, CC BY 3.0) gardé tel quel,
  avec son bloc de licence ; source citée dans le pied de page avec un lien vers tanzil.net.
  Détection sans IA dans `lib/quran.ts` (normalisation, index de suites de 3 mots, tolérance réglable
  dans `SETTINGS`), appliquée côté serveur dans `app/api/transcribe/route.ts`. Tests : `npm test`.
  Isti'adha remplacée seulement seule sur sa ligne ou en tête de ligne (formule, pas un verset).
  Formule d'ouverture « بسم الله الرحمن الرحيم » (seule, ou suivie de « الحمد لله رب العالمين ») :
  JAMAIS remplacée (ouverture d'un cours, d'un livre, d'un chapitre, pas une récitation), sauf si elle
  est annoncée comme citation (« قال تعالى », « قوله تعالى », « قال الله »…) ou si la récitation
  d'al-Fātiḥa continue (verset 3 et plus) ; une autre sourate récitée depuis sa basmala reste un verset.
  Invocation : un passage qui suit « اللهم » (3 mots avant au plus, même phrase) ou commence par lui
  n'est pas un verset (« اللهم لا علم لنا إلا ما علمتنا »), sauf s'il est annoncé comme citation
  (`isCitation`, `SKIP` dans `accept`, `lib/quran.ts`). Passage de moins
  de 8 mots : correspondance exacte obligatoire (aucune lettre de l'auteur changée) ; détection bloc
  par bloc (`replaceQuranInBlocks`), jamais dans les vers.
  Versets pris par l'IA pour des vers (PDF) : la consigne le lui interdit, et en secours un « vers »
  qui contient ﴿ ﴾ ou dont au moins 60 % des mots sont reconnus dans Tanzil (`isMostlyQuran`)
  redevient un paragraphe (`quranVersesToProse` dans `lib/document.ts`, lignes de suite réunies),
  puis reçoit le texte officiel. Écriture coranique en un mot « يأيها » = « يا أيها » (`JOINED`).
  Verset coupé entre deux extraits audio de 2 minutes : après chaque extrait, `joinQuranAcross`
  (`lib/quran.ts`, via `/api/quran` avec { previous, next }) prolonge un verset reconnu par les mots
  libres de l'autre côté de la coupure (ou reconnaît un verset trop court de chaque côté) ; le verset
  entier va à la fin de l'extrait précédent, avant le repère de temps (comme `joinCutSentence`).
- Sous-titres : nettoyage sans IA dans `lib/subtitles.ts` (lecture, doublons, paragraphes, morceaux
  d'environ 1 500 mots coupés à une fin de phrase ou au plus long silence, contrôle des mots) ;
  mise en forme par l'IA dans `formatSubtitles` (`lib/gemini.ts`, prompt système strict), via `/api/format` ;
  versets via `/api/quran`. Tests : `tests/subtitles.test.mjs`. Word (.docx) lu dans le navigateur sans IA
  (`lib/docx.ts`, bibliothèque `jszip`, déjà utilisée par `docx`) : texte exact, tabulations gardées.
- Nom du site : « Harakat Nass » (حَرَكَاتُ النَّصِّ). Style classique islamique : vert profond, doré,
  fond crème, motif géométrique dans l'en-tête, police arabe Amiri. Couleurs dans `app/globals.css`.
- Pas de service payant sans mon accord.

## Règles de sécurité (obligatoires)
- Aucune clé d'API dans le code ni dans git : uniquement dans `.env.local` (ignoré par git) et sur Vercel.
- Les appels à l'intelligence artificielle se font côté serveur, jamais depuis le navigateur.
- Aucun fichier utilisateur conservé.
- Ne jamais afficher d'erreur technique brute à l'utilisateur.

## Règles de qualité sur l'arabe
- L'IA ne génère JAMAIS de numéro de verset, de source de hadith ni de nom de savant.
  Les références de versets viennent uniquement du fichier Tanzil, jamais de l'IA.
- Ne jamais présenter un texte comme « vérifié » : il est toujours marqué « non relu ».
- Tester l'affichage RTL et les harakat à l'écran et dans le PDF (pas de chevauchement, ordre correct
  dans les phrases mélangées arabe/français).

## Façon de travailler
- Après chaque changement qui marche : propose un commit git avec un message clair.
- Avant de dire « c'est terminé », lance l'application et vérifie toi-même que ça fonctionne.
- Si une décision importante se présente (service payant, nouvelle bibliothèque), demande-moi d'abord.
- Code simple et lisible plutôt que malin.
