// Remplace les versets du Coran reconnus par le texte officiel (Tanzil), sans IA.
// Avec { previous, next } : réunit un verset coupé entre deux extraits de 2 minutes.

import { NextResponse } from "next/server";
import { joinQuranAcross, replaceQuranInBlocks } from "@/lib/quran";

export async function POST(request: Request) {
  const { text, previous, next } = (await request.json()) as {
    text?: string;
    previous?: string;
    next?: string;
  };
  if (typeof previous === "string" && typeof next === "string") {
    try {
      const [before, after] = joinQuranAcross(previous, next);
      return NextResponse.json({ previous: before, next: after });
    } catch (error) {
      console.error("Erreur pendant la réunion d'un verset coupé :", error);
      return NextResponse.json({ previous, next });
    }
  }
  if (typeof text !== "string") {
    return NextResponse.json({ error: "Aucun texte." }, { status: 400 });
  }
  try {
    return NextResponse.json({ text: replaceQuranInBlocks(text) });
  } catch (error) {
    console.error("Erreur pendant la détection des versets :", error);
    return NextResponse.json({ text });
  }
}
