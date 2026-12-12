import { NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface GenieInteractionsServer {
  create?: (opts: { model: string; api_version: string }) => Promise<{ id?: string }>;
  authTokens?: {
    create?: (
      id: string,
      opts: { api_version: string }
    ) => Promise<{ auth_token?: string; token?: string; name?: string }>;
  };
}

export async function POST() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: 'Brak GEMINI_API_KEY w Vercel. Dodaj klucz z Google AI Studio (Tier 1) i zrób Redeploy.' },
      { status: 500 }
    );
  }

  try {
    const serverAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
    });

    const interactionsApi = (serverAi as unknown as { interactions?: GenieInteractionsServer }).interactions;
    if (!interactionsApi?.create || !interactionsApi?.authTokens?.create) {
      return NextResponse.json(
        { error: 'Zainstalowana wersja @google/genai nie udostępnia jeszcze API Interactions dla Genie 4.' },
        { status: 500 }
      );
    }

    const interaction = await interactionsApi.create({
      model: 'genie-4',
      api_version: 'v1beta',
    });

    if (!interaction?.id) {
      return NextResponse.json({ error: 'Serwer Google nie zwrócił ID sesji Genie 4.' }, { status: 502 });
    }

    const tokenRes = await interactionsApi.authTokens.create(interaction.id, {
      api_version: 'v1beta',
    });

    const authToken = tokenRes?.auth_token ?? tokenRes?.token ?? tokenRes?.name;
    if (!authToken) {
      return NextResponse.json({ error: 'Nie udało się utworzyć jednorazowego tokena sesji Genie 4.' }, { status: 502 });
    }

    return NextResponse.json({
      interactionId: interaction.id,
      authToken,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Błąd tworzenia sesji Genie 4';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
