'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GoogleGenAI, InteractionWebRTCTransport } from '@google/genai';

type HouseStyle = 'barn' | 'villa' | 'timber';
type SeasonId = 'spring' | 'summer' | 'autumn' | 'winter';
type TimeOfDayId = 'dawn' | 'noon' | 'golden' | 'night';

interface GenieSession {
  transport?: InteractionWebRTCTransport;
  send: (payload: unknown) => Promise<void> | void;
  receive: () => AsyncIterable<{ event_type?: string; error?: { message?: string } }>;
  complete: () => Promise<void>;
  cancel?: () => Promise<void>;
}

interface GenieInteractionsClient {
  connect?: (
    id: string,
    opts: { transport: InteractionWebRTCTransport | 'webrtc'; api_version: string },
    cfg: { timeout_ms: number }
  ) => Promise<GenieSession>;
}

interface GenieArchitectPortalProps {
  coords: { lat: number; lng: number; zoom: number };
  weather: { windSpeedKmh: number; windDirDeg: number; cloudCover: number };
  onClose: () => void;
  onCleanCapture: () => void;
}

const HOUSE_STYLES: Record<HouseStyle, { label: string; prompt: string }> = {
  barn: {
    label: '🏡 Nowoczesna Stodoła',
    prompt:
      'a luxury modern minimalist barn-style house with charred larch timber facade, dark anthracite standing-seam roof, and huge floor-to-ceiling sliding glass patio doors left wide open revealing a warm Scandinavian living room with oak floors, fireplace, sofa, and kitchen island',
  },
  villa: {
    label: '🏛 Willa Panoramiczna',
    prompt:
      'a contemporary white architectural lakeside villa with cantilevered concrete terrace, frameless glass railings, infinity deck, and wide-open sliding glass walls leading directly into a bright minimalist interior living room with natural travertine stone and warm wood accents',
  },
  timber: {
    label: '🌲 Dom Drewniany',
    prompt:
      'an organic contemporary Nordic timber house crafted from warm natural pine and stone with a covered wrap-around wooden veranda, wide-open glass terrace doors revealing a cozy vaulted-ceiling interior with exposed beams and panoramic lake views',
  },
};

const SEASONS: Record<SeasonId, { label: string; setup: string; steer: string }> = {
  spring: {
    label: '🌸 Wiosna',
    setup: 'fresh spring season with blooming fruit trees, vibrant young green leaves, lush lakeside grass, and crisp blue sky',
    steer: 'Smoothly transform the season to fresh spring with bright green young leaves, blooming white blossoms, and lush green lawn',
  },
  summer: {
    label: '☀️ Lato',
    setup: 'warm sunny high summer with rich deep-green oak and birch foliage, sparkling turquoise-blue lake water, and clear skies',
    steer: 'Smoothly transform the season to warm sunny summer with lush deep-green foliage, vibrant warm sunlight, and sparkling blue lake water',
  },
  autumn: {
    label: '🍂 Jesień',
    setup: 'golden Polish autumn with amber, copper, and golden-yellow birch trees, crisp air, and soft reflections on the lake',
    steer: 'Smoothly transform the season to golden autumn with warm amber and yellow leaves on the trees and fallen golden leaves along the garden path',
  },
  winter: {
    label: '❄️ Zima',
    setup: 'crisp winter wonderland with fresh powdery snow blanketing the roof, garden, and pine branches, light snowflakes falling, and warm glowing interior lights',
    steer: 'Smoothly transform the season to crisp winter with fresh white snow covering the garden, terrace edges, and pine trees, gentle snow falling outside while the house interior glows warmly',
  },
};

const TIMES: Record<TimeOfDayId, { label: string; setup: string; steer: string }> = {
  dawn: {
    label: '🌅 Świt',
    setup: 'peaceful early morning dawn with soft rose-gold sunrise mist rising gently over the calm lake surface',
    steer: 'Gradually shift the lighting to peaceful misty sunrise dawn with soft pink-gold sunlight low over the lake',
  },
  noon: {
    label: '🌤 Południe',
    setup: 'bright natural midday sunlight with crisp architectural shadows and clear visibility across the lake and surrounding hills',
    steer: 'Gradually shift the lighting to bright crisp midday daylight with clear sky and sharp sunlit reflections on the water',
  },
  golden: {
    label: '🌇 Złota godzina',
    setup: 'cinematic warm golden-hour sunset casting long amber sunbeams across the timber terrace, glass facade, and rippling lake water',
    steer: 'Gradually shift the lighting to warm golden-hour sunset with long amber sunbeams reflecting across the lake and glass windows',
  },
  night: {
    label: '🌙 Noc',
    setup: 'deep twilight blue-hour night with warm 2700K architectural LED lighting glowing inside the living room, illuminated garden paths, terrace lamps, and shimmering reflections on the dark lake',
    steer: 'Gradually transition to atmospheric evening nightfall, turning on warm golden interior living room lights, fireplace glow, and subtle outdoor terrace and garden path lights reflecting on the dark lake',
  },
};

const COST_PLN_PER_SEC = 0.41;

function buildArchitectWorldPrompt(
  house: HouseStyle,
  season: SeasonId,
  tod: TimeOfDayId,
  coords: { lat: number; lng: number },
  windKmh: number
): string {
  const h = HOUSE_STYLES[house].prompt;
  const s = SEASONS[season].setup;
  const t = TIMES[tod].setup;
  const w = Math.max(4, Math.round(windKmh));

  return (
    `Photorealistic real-world first-person architectural walkthrough on a scenic waterfront building plot overlooking a wide Polish lake (${coords.lat.toFixed(4)}N, ${coords.lng.toFixed(4)}E). ` +
    `Standing on the landscaped gravel-and-stone garden path 8 meters outside ${h}. ` +
    `Behind and to the side of the house stretches the shimmering lake shoreline with a wooden pier, reeds, birch and pine trees, and neighboring lakeside greenery. ` +
    `The wide sliding glass doors of the house stand open so the viewer can walk seamlessly from the lakeside garden onto the wooden deck, step directly inside the furnished living room, look back out through the panoramic glass windows at the lake, and walk back outside around the property. ` +
    `Season: ${s}. Lighting: ${t}. ` +
    `Physics: gentle ${w} km/h breeze creating natural ripples on the lake water and soft swaying in the surrounding tree canopies. ` +
    `Ultra-realistic architectural photography look, steady camera, natural depth. ` +
    `Ambient stereo audio: gentle wind in trees, soft lake waves lapping near the shore, footsteps on gravel and oak flooring, no background music.`
  );
}

async function compressReferenceImageForWebRTC(file: File): Promise<{ base64: string; kb: number }> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Brak kontekstu Canvas');

  const srcRatio = bitmap.width / bitmap.height;
  const dstRatio = 16 / 9;
  let sx = 0;
  let sy = 0;
  let sw = bitmap.width;
  let sh = bitmap.height;
  if (srcRatio > dstRatio) {
    sw = bitmap.height * dstRatio;
    sx = (bitmap.width - sw) / 2;
  } else {
    sh = bitmap.width / dstRatio;
    sy = (bitmap.height - sh) / 2;
  }
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, 640, 360);
  bitmap.close();

  for (const quality of [0.76, 0.64, 0.52, 0.42, 0.34]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const base64 = dataUrl.split(',')[1] || '';
    const rawBytes = Math.ceil((base64.length * 3) / 4);
    if (rawBytes <= 40000) {
      return { base64, kb: Math.round(rawBytes / 1024) };
    }
  }
  const fallbackUrl = canvas.toDataURL('image/jpeg', 0.28);
  const fallbackB64 = fallbackUrl.split(',')[1] || '';
  return { base64: fallbackB64, kb: Math.round((fallbackB64.length * 3) / 4096) };
}

export function GenieArchitectPortal({
  coords,
  weather,
  onClose,
  onCleanCapture,
}: GenieArchitectPortalProps) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sessionRef = useRef<GenieSession | null>(null);
  const transportRef = useRef<InteractionWebRTCTransport | null>(null);
  const activeIntervalsRef = useRef<Array<ReturnType<typeof setInterval>>>([]);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mediaPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const noFrameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasVideoFrameRef = useRef(false);
  const stoppingRef = useRef(false);

  const [houseStyle, setHouseStyle] = useState<HouseStyle>('barn');
  const [season, setSeason] = useState<SeasonId>('summer');
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDayId>('golden');
  const [budgetSeconds, setBudgetSeconds] = useState<20 | 30 | 45>(20);
  const [refImage, setRefImage] = useState<{ base64: string; kb: number; name: string } | null>(null);

  const [phase, setPhase] = useState<'setup' | 'connecting' | 'live' | 'stopping'>('setup');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [hasVideoFrame, setHasVideoFrame] = useState(false);
  const [isMuted, setIsMuted] = useState(true);
  const [needsPlayTap, setNeedsPlayTap] = useState(false);
  const [diagText, setDiagText] = useState('');
  const [statusMsg, setStatusMsg] = useState('Gotowy do startu sesji 3D WebRTC');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [customSteer, setCustomSteer] = useState('');
  const [activeKey, setActiveKey] = useState<string | null>(null);

  useEffect(() => {
    const el = modalRef.current;
    if (!el) return;
    const stopNative = (ev: Event) => ev.stopPropagation();
    el.addEventListener('pointerdown', stopNative);
    el.addEventListener('pointerup', stopNative);
    el.addEventListener('touchstart', stopNative);
    el.addEventListener('touchend', stopNative);
    return () => {
      el.removeEventListener('pointerdown', stopNative);
      el.removeEventListener('pointerup', stopNative);
      el.removeEventListener('touchstart', stopNative);
      el.removeEventListener('touchend', stopNative);
    };
  }, []);

  const clearSteerTimers = useCallback(() => {
    activeIntervalsRef.current.forEach((t) => clearInterval(t));
    activeIntervalsRef.current = [];
  }, []);

  const clearAuxTimers = useCallback(() => {
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    if (mediaPollRef.current) {
      clearInterval(mediaPollRef.current);
      mediaPollRef.current = null;
    }
    if (noFrameTimerRef.current) {
      clearTimeout(noFrameTimerRef.current);
      noFrameTimerRef.current = null;
    }
  }, []);

  const stopSession = useCallback(
    async (reason?: string) => {
      if (stoppingRef.current) return;
      stoppingRef.current = true;
      clearSteerTimers();
      clearAuxTimers();

      const active = sessionRef.current;
      sessionRef.current = null;
      transportRef.current = null;

      if (active) {
        setPhase('stopping');
        setStatusMsg(reason || 'Zamykanie sesji i zatrzymywanie rozliczania...');
        try {
          await active.complete();
        } catch {
          try {
            await active.cancel?.();
          } catch {
            // Ignorujemy błąd zamknięcia
          }
        }
      }

      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
      }
      hasVideoFrameRef.current = false;
      setHasVideoFrame(false);
      setNeedsPlayTap(false);
      setDiagText('');
      setPhase('setup');
      setStatusMsg(reason || 'Sesja zakończona bezpiecznie (rozliczanie zatrzymane).');
      stoppingRef.current = false;
    },
    [clearAuxTimers, clearSteerTimers]
  );

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (sessionRef.current) {
        try {
          void sessionRef.current.complete();
        } catch {
          // Zamykanie przy wyjściu ze strony
        }
      }
    };
    window.addEventListener('pagehide', handleBeforeUnload);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('pagehide', handleBeforeUnload);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      void stopSession();
    };
  }, [stopSession]);

  useEffect(() => {
    if (phase !== 'live') return;
    const keyMap: Record<string, string> = {
      KeyW: 'key_w',
      KeyS: 'key_s',
      KeyA: 'key_a',
      KeyD: 'key_d',
      ArrowUp: 'arrow_up',
      ArrowDown: 'arrow_down',
      ArrowLeft: 'arrow_left',
      ArrowRight: 'arrow_right',
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (document.activeElement?.tagName === 'INPUT') return;
      const mapped = keyMap[e.code];
      if (!mapped || !sessionRef.current) return;
      e.preventDefault();
      setActiveKey(mapped);
      void sessionRef.current.send({ event_type: 'user_action', action: 'key_down', input: mapped });
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const mapped = keyMap[e.code];
      if (!mapped || !sessionRef.current) return;
      setActiveKey((prev) => (prev === mapped ? null : prev));
      void sessionRef.current.send({ event_type: 'user_action', action: 'key_up', input: mapped });
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [phase]);

  const triggerWorldSteer = useCallback(
    (promptText: string, label: string) => {
      if (!sessionRef.current || phase !== 'live') return;
      clearSteerTimers();
      setStatusMsg(`Zmiana na żywo: ${label}...`);

      let sent = 0;
      let timer: ReturnType<typeof setInterval> | null = null;
      const sendOnce = () => {
        if (!sessionRef.current || sent >= 10) {
          if (timer) clearInterval(timer);
          return;
        }
        sent += 1;
        try {
          void sessionRef.current.send(promptText);
        } catch {
          if (timer) clearInterval(timer);
        }
      };
      timer = setInterval(sendOnce, 150);
      activeIntervalsRef.current.push(timer);
      sendOnce();
    },
    [clearSteerTimers, phase]
  );

  const sendActionDown = (inputKey: string) => {
    if (!sessionRef.current || phase !== 'live') return;
    setActiveKey(inputKey);
    try {
      void sessionRef.current.send({ event_type: 'user_action', action: 'key_down', input: inputKey });
    } catch {
      // Ignoruj podczas zamykania
    }
  };

  const sendActionUp = (inputKey: string) => {
    if (!sessionRef.current || phase !== 'live') return;
    setActiveKey((prev) => (prev === inputKey ? null : prev));
    try {
      void sessionRef.current.send({ event_type: 'user_action', action: 'key_up', input: inputKey });
    } catch {
      // Ignoruj podczas zamykania
    }
  };

  const tryPlayVideo = useCallback(async (unmute?: boolean) => {
    const v = videoRef.current;
    if (!v) return;
    v.playsInline = true;
    v.setAttribute('playsinline', 'true');
    v.setAttribute('webkit-playsinline', 'true');
    if (unmute === true) {
      v.muted = false;
      setIsMuted(false);
    } else if (unmute === false) {
      v.muted = true;
      setIsMuted(true);
    }
    try {
      await v.play();
      setNeedsPlayTap(false);
    } catch {
      // Fallback: wymuszamy wyciszenie dla Safari iPadOS
      v.muted = true;
      setIsMuted(true);
      try {
        await v.play();
        setNeedsPlayTap(false);
      } catch {
        setNeedsPlayTap(true);
      }
    }
  }, []);

  const markVideoReady = useCallback(() => {
    const v = videoRef.current;
    if (!v || v.videoWidth <= 0) return;
    if (!hasVideoFrameRef.current) {
      hasVideoFrameRef.current = true;
      setHasVideoFrame(true);
      setNeedsPlayTap(false);
      if (noFrameTimerRef.current) {
        clearTimeout(noFrameTimerRef.current);
        noFrameTimerRef.current = null;
      }
      setStatusMsg('NA ŻYWO · Steruj padem (W/A/S/D + strzałki) i zmieniaj pory roku!');
    }
  }, []);

  const startLiveSession = async () => {
    setErrorMsg(null);
    hasVideoFrameRef.current = false;
    setHasVideoFrame(false);
    setNeedsPlayTap(false);
    setIsMuted(true);
    setPhase('connecting');
    setElapsedSec(0);
    setDiagText('Przygotowanie ekranu wideo iPadOS...');
    setStatusMsg('Tworzenie bezpiecznej sesji Genie 4...');

    // Czekamy 1 klatkę, aby kontener <video> był już widoczny w DOM przed podpięciem WebRTC
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    const videoEl = videoRef.current;
    if (videoEl) {
      videoEl.muted = true;
      videoEl.autoplay = true;
      videoEl.playsInline = true;
      videoEl.setAttribute('muted', 'true');
      videoEl.setAttribute('playsinline', 'true');
      videoEl.setAttribute('webkit-playsinline', 'true');
    }

    try {
      const res = await fetch('/api/sprytolupa/genie/session', { method: 'POST' });
      const data = (await res.json()) as { interactionId?: string; authToken?: string; error?: string };
      if (!res.ok || !data?.interactionId || !data?.authToken) {
        throw new Error(data?.error || `Błąd serwera (${res.status})`);
      }

      setStatusMsg('Łączenie strumienia wideo 720p + audio 48 kHz (WebRTC)...');
      const clientAi = new GoogleGenAI({
        apiKey: data.authToken,
        apiVersion: 'v1beta',
      });

      // Podpinamy <video> w transporcie PRZED connect(), żeby złapać pierwszą ścieżkę wideo
      const transport = new InteractionWebRTCTransport({
        videoElement: videoEl,
        onPeerConnection: (pc) => {
          const peer = pc as RTCPeerConnection;
          peer.addEventListener('iceconnectionstatechange', () => {
            setDiagText(`ICE: ${peer.iceConnectionState}`);
          });
          peer.addEventListener('track', (ev: RTCTrackEvent) => {
            const v = videoRef.current;
            if (!v) return;
            const stream = ev.streams?.[0] ?? (transport.remoteMediaStream as unknown as MediaStream | undefined);
            if (stream && v.srcObject !== stream) {
              v.srcObject = stream;
            }
            void tryPlayVideo(false);
          });
        },
      });
      transportRef.current = transport;

      const interactionsApi = (clientAi as unknown as { interactions?: GenieInteractionsClient }).interactions;
      if (!interactionsApi?.connect) {
        throw new Error('Brak klienta WebRTC w pakiecie @google/genai.');
      }

      const session = await interactionsApi.connect(
        data.interactionId,
        { transport, api_version: 'v1beta' },
        { timeout_ms: 30000 }
      );
      sessionRef.current = session;

      if (videoEl) {
        transport.setVideoElement(videoEl);
      }

      // Nasłuch zdarzeń i błędów serwera w tle
      void (async () => {
        try {
          for await (const event of session.receive()) {
            if (event?.event_type === 'error') {
              const errText = event?.error?.message || 'Błąd strumienia Genie 4';
              setErrorMsg(errText);
              void stopSession(`Przerwano: ${errText}`);
              break;
            }
            if (event?.event_type === 'interaction.completed') {
              break;
            }
          }
        } catch {
          // Zamykanie strumienia
        }
      })();

      // Wysłanie opisu świata 3D (dom nad jeziorem)
      setStatusMsg('Generowanie 1. klatki domu 3D nad jeziorem (ok. 5–8 s)...');
      const promptText = buildArchitectWorldPrompt(
        houseStyle,
        season,
        timeOfDay,
        coords,
        weather.windSpeedKmh
      );

      const setupPayload: Record<string, unknown> = {
        event_type: 'world_setup',
        world_prompt: { text: promptText },
      };
      if (refImage?.base64) {
        setupPayload.reference_image = {
          mime_type: 'image/jpeg',
          data: refImage.base64,
        };
      }
      await session.send(setupPayload);

      setPhase('live');

      // Aktywne pilnowanie podpięcia strumienia i odtwarzania w Safari na iPadOS
      mediaPollRef.current = setInterval(() => {
        const v = videoRef.current;
        const tr = transportRef.current;
        if (!v || !tr) return;

        const remoteStream = tr.remoteMediaStream as unknown as MediaStream | undefined;
        const videoTracks = remoteStream?.getVideoTracks?.().length ?? 0;
        const iceState = (tr.peerConnection as RTCPeerConnection | undefined)?.iceConnectionState ?? 'brak';

        if (remoteStream && v.srcObject !== remoteStream) {
          v.srcObject = remoteStream;
          void tryPlayVideo(false);
        } else if (v.srcObject && v.paused && !needsPlayTap) {
          void tryPlayVideo(false);
        }

        if (v.videoWidth > 0) {
          setDiagText(`${v.videoWidth}×${v.videoHeight} · ${iceState}`);
          markVideoReady();
        } else {
          setDiagText(`ICE: ${iceState} · wideo: ${videoTracks} · stan: ${v.readyState}`);
        }
      }, 350);

      // Twardy bezpiecznik: jeśli w 14 s nie dotrze pierwsza klatka, automatycznie zamykamy sesję
      noFrameTimerRef.current = setTimeout(() => {
        if (!hasVideoFrameRef.current && sessionRef.current) {
          const tr = transportRef.current;
          const iceState = (tr?.peerConnection as RTCPeerConnection | undefined)?.iceConnectionState ?? 'nieznany';
          const tracks = (tr?.remoteMediaStream as unknown as MediaStream | undefined)?.getVideoTracks?.().length ?? 0;
          setErrorMsg(`Brak klatek wideo po 14s (ICE: ${iceState}, ścieżki: ${tracks}). Sesja zamknięta, by chronić budżet.`);
          void stopSession('Auto-STOP: brak obrazu po 14s — koszt zatrzymany.');
        }
      }, 14000);

      const startedAt = Date.now();
      countdownRef.current = setInterval(() => {
        const sec = Math.floor((Date.now() - startedAt) / 1000);
        setElapsedSec(sec);
        if (sec >= budgetSeconds) {
          void stopSession(`Osiągnięto bezpieczny limit ${budgetSeconds}s — rozliczanie zatrzymane.`);
        }
      }, 250);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Nie udało się połączyć z Genie 4 WebRTC';
      setErrorMsg(msg);
      await stopSession();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressReferenceImageForWebRTC(file);
      setRefImage({ ...compressed, name: file.name });
      setErrorMsg(null);
    } catch {
      setErrorMsg('Nie udało się przetworzyć zdjęcia referencyjnego.');
    }
  };

  const estCostPln = (elapsedSec * COST_PLN_PER_SEC).toFixed(2);
  const maxCostPln = Math.round(budgetSeconds * COST_PLN_PER_SEC);
  const remainingSec = Math.max(0, budgetSeconds - elapsedSec);

  const padBtnStyle = (keyId: string): React.CSSProperties => ({
    width: 44,
    height: 44,
    borderRadius: 12,
    border: '1px solid rgba(110, 231, 183, 0.45)',
    background: activeKey === keyId ? '#10b981' : 'rgba(6, 30, 24, 0.78)',
    color: activeKey === keyId ? '#022c22' : '#ecfdf5',
    fontWeight: 800,
    fontSize: 15,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    touchAction: 'none',
    cursor: 'pointer',
  });

  return (
    <div
      ref={modalRef}
      style={{
        position: 'fixed',
        inset: phase === 'live' || phase === 'connecting' ? 10 : 'auto 12px 16px 12px',
        margin: phase === 'live' || phase === 'connecting' ? 0 : '0 auto',
        maxWidth: phase === 'live' || phase === 'connecting' ? '100%' : 640,
        maxHeight: phase === 'live' || phase === 'connecting' ? 'calc(100dvh - 20px)' : '82dvh',
        zIndex: 1100,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: 14,
        borderRadius: 18,
        background: 'rgba(4, 20, 17, 0.96)',
        border: '1px solid rgba(52, 211, 153, 0.50)',
        backdropFilter: 'blur(18px)',
        WebkitBackdropFilter: 'blur(18px)',
        color: '#ecfdf5',
        fontFamily: 'system-ui, sans-serif',
        boxShadow: '0 20px 50px rgba(0, 0, 0, 0.65)',
        overflowY: 'auto',
        touchAction: 'pan-y',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 800, color: '#6ee7b7' }}>
            🌀 SprytoLupa · Genie 4 WebRTC 3D
          </div>
          <div style={{ fontSize: 11, color: '#a7f3d0' }}>
            Działka {coords.lat.toFixed(4)}°N, {coords.lng.toFixed(4)}°E · Wiatr {Math.round(weather.windSpeedKmh)} km/h
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {phase === 'live' && (
            <div
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                background: remainingSec <= 7 ? 'rgba(239, 68, 68, 0.28)' : 'rgba(16, 185, 129, 0.22)',
                border: `1px solid ${remainingSec <= 7 ? '#ef4444' : '#10b981'}`,
                fontSize: 11.5,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              ⏱ {elapsedSec}s / {budgetSeconds}s · ~{estCostPln} zł
            </div>
          )}

          {phase === 'live' || phase === 'connecting' ? (
            <button
              type="button"
              onClick={() => void stopSession('Zatrzymano ręcznie — rozliczanie zakończone.')}
              style={{
                border: 0,
                borderRadius: 999,
                padding: '7px 14px',
                background: '#ef4444',
                color: '#fff',
                fontWeight: 800,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              ■ STOP (zakończ koszt)
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              style={{
                border: '1px solid rgba(255,255,255,0.22)',
                borderRadius: 999,
                padding: '5px 12px',
                background: 'rgba(255,255,255,0.08)',
                color: '#fff',
                fontSize: 11.5,
                cursor: 'pointer',
              }}
            >
              Zamknij
            </button>
          )}
        </div>
      </div>

      <div
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '16 / 9',
          maxHeight: phase === 'live' || phase === 'connecting' ? '58dvh' : 220,
          borderRadius: 14,
          overflow: 'hidden',
          background: '#020b09',
          border: '1px solid rgba(110, 231, 183, 0.28)',
          display: phase === 'setup' ? 'none' : 'block',
        }}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={isMuted}
          onLoadedData={markVideoReady}
          onPlaying={markVideoReady}
          onResize={markVideoReady}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />

        {/* Czytelny ekran oczekiwania na 1. klatkę z diagnostyką na żywo */}
        {(phase === 'connecting' || (phase === 'live' && !hasVideoFrame)) && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(2, 12, 10, 0.78)',
              textAlign: 'center',
              padding: 16,
              gap: 8,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 800, color: '#6ee7b7' }}>
              {phase === 'connecting' ? 'Łączenie z Genie 4 WebRTC...' : 'Generowanie świata 3D (ok. 5–8 s)...'}
            </div>
            <div style={{ fontSize: 12, color: '#d1fae5' }}>{statusMsg}</div>
            {diagText && (
              <div style={{ fontSize: 11, color: '#99f6e4', opacity: 0.85 }}>
                Diagnostyka: {diagText}
              </div>
            )}
            {needsPlayTap && (
              <button
                type="button"
                onClick={() => void tryPlayVideo(true)}
                style={{
                  marginTop: 6,
                  border: 0,
                  borderRadius: 999,
                  padding: '10px 18px',
                  background: '#10b981',
                  color: '#022c22',
                  fontWeight: 900,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                ▶ Pokaż obraz i włącz dźwięk
              </button>
            )}
          </div>
        )}

        {/* Przycisk Włącz/Wycisz dźwięk (Safari wymaga bezpośredniego dotknięcia do odciszenia) */}
        {phase === 'live' && hasVideoFrame && (
          <button
            type="button"
            onClick={() => void tryPlayVideo(isMuted)}
            style={{
              position: 'absolute',
              top: 10,
              left: 10,
              border: '1px solid rgba(110, 231, 183, 0.55)',
              borderRadius: 999,
              padding: '6px 12px',
              background: isMuted ? 'rgba(16, 185, 129, 0.92)' : 'rgba(6, 30, 24, 0.78)',
              color: isMuted ? '#022c22' : '#ecfdf5',
              fontWeight: 800,
              fontSize: 11.5,
              cursor: 'pointer',
            }}
          >
            {isMuted ? '🔇 Włącz dźwięk' : '🔊 Dźwięk ON'}
          </button>
        )}

        {phase === 'live' && hasVideoFrame && (
          <>
            <div
              style={{
                position: 'absolute',
                left: 12,
                bottom: 12,
                display: 'grid',
                gridTemplateColumns: '44px 44px 44px',
                gap: 5,
                opacity: 0.9,
              }}
            >
              <div />
              <button
                type="button"
                aria-label="Do przodu"
                style={padBtnStyle('key_w')}
                onPointerDown={() => sendActionDown('key_w')}
                onPointerUp={() => sendActionUp('key_w')}
                onPointerLeave={() => sendActionUp('key_w')}
                onPointerCancel={() => sendActionUp('key_w')}
              >
                W
              </button>
              <div />
              <button
                type="button"
                aria-label="W lewo"
                style={padBtnStyle('key_a')}
                onPointerDown={() => sendActionDown('key_a')}
                onPointerUp={() => sendActionUp('key_a')}
                onPointerLeave={() => sendActionUp('key_a')}
                onPointerCancel={() => sendActionUp('key_a')}
              >
                A
              </button>
              <button
                type="button"
                aria-label="Do tyłu"
                style={padBtnStyle('key_s')}
                onPointerDown={() => sendActionDown('key_s')}
                onPointerUp={() => sendActionUp('key_s')}
                onPointerLeave={() => sendActionUp('key_s')}
                onPointerCancel={() => sendActionUp('key_s')}
              >
                S
              </button>
              <button
                type="button"
                aria-label="W prawo"
                style={padBtnStyle('key_d')}
                onPointerDown={() => sendActionDown('key_d')}
                onPointerUp={() => sendActionUp('key_d')}
                onPointerLeave={() => sendActionUp('key_d')}
                onPointerCancel={() => sendActionUp('key_d')}
              >
                D
              </button>
            </div>

            <div
              style={{
                position: 'absolute',
                right: 12,
                bottom: 12,
                display: 'grid',
                gridTemplateColumns: '44px 44px 44px',
                gap: 5,
                opacity: 0.9,
              }}
            >
              <div />
              <button
                type="button"
                aria-label="Spójrz w górę"
                style={padBtnStyle('arrow_up')}
                onPointerDown={() => sendActionDown('arrow_up')}
                onPointerUp={() => sendActionUp('arrow_up')}
                onPointerLeave={() => sendActionUp('arrow_up')}
                onPointerCancel={() => sendActionUp('arrow_up')}
              >
                ▲
              </button>
              <div />
              <button
                type="button"
                aria-label="Obrót w lewo"
                style={padBtnStyle('arrow_left')}
                onPointerDown={() => sendActionDown('arrow_left')}
                onPointerUp={() => sendActionUp('arrow_left')}
                onPointerLeave={() => sendActionUp('arrow_left')}
                onPointerCancel={() => sendActionUp('arrow_left')}
              >
                ◄
              </button>
              <button
                type="button"
                aria-label="Spójrz w dół"
                style={padBtnStyle('arrow_down')}
                onPointerDown={() => sendActionDown('arrow_down')}
                onPointerUp={() => sendActionUp('arrow_down')}
                onPointerLeave={() => sendActionUp('arrow_down')}
                onPointerCancel={() => sendActionUp('arrow_down')}
              >
                ▼
              </button>
              <button
                type="button"
                aria-label="Obrót w prawo"
                style={padBtnStyle('arrow_right')}
                onPointerDown={() => sendActionDown('arrow_right')}
                onPointerUp={() => sendActionUp('arrow_right')}
                onPointerLeave={() => sendActionUp('arrow_right')}
                onPointerCancel={() => sendActionUp('arrow_right')}
              >
                ►
              </button>
            </div>
          </>
        )}
      </div>

      {phase === 'live' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() =>
                triggerWorldSteer(
                  'Walk smoothly through the wide-open sliding glass doors straight inside the bright modern living room with oak floor, sofa, fireplace, and panoramic view out to the lake',
                  'Wejście do wnętrza domu'
                )
              }
              style={{
                border: '1px solid rgba(52, 211, 153, 0.5)',
                borderRadius: 999,
                padding: '5px 10px',
                background: 'rgba(16, 185, 129, 0.25)',
                color: '#ecfdf5',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              🚪 Wejdź do salonu
            </button>
            <button
              type="button"
              onClick={() =>
                triggerWorldSteer(
                  'Step smoothly outside onto the wooden lakeside terrace and landscaped garden looking out at the house facade and water',
                  'Wyjście na taras i ogród'
                )
              }
              style={{
                border: '1px solid rgba(52, 211, 153, 0.4)',
                borderRadius: 999,
                padding: '5px 10px',
                background: 'rgba(255,255,255,0.09)',
                color: '#ecfdf5',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              🌿 Wyjdź na taras
            </button>
            <button
              type="button"
              onClick={() =>
                triggerWorldSteer(
                  'Walk down the garden path directly to the wooden pier on the lakeside shoreline with gentle waves lapping nearby',
                  'Podejście nad jezioro'
                )
              }
              style={{
                border: '1px solid rgba(52, 211, 153, 0.4)',
                borderRadius: 999,
                padding: '5px 10px',
                background: 'rgba(255,255,255,0.09)',
                color: '#ecfdf5',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              ⚓ Nad brzeg jeziora
            </button>
            <button
              type="button"
              onClick={() =>
                triggerWorldSteer(
                  'Smoothly rise upward like a stabilized aerial drone 35 meters above the house roof, revealing the whole building plot, surrounding trees, and wide lake panorama',
                  'Wzlot dronem nad działkę'
                )
              }
              style={{
                border: '1px solid rgba(56, 189, 248, 0.5)',
                borderRadius: 999,
                padding: '5px 10px',
                background: 'rgba(14, 165, 233, 0.22)',
                color: '#e0f2fe',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              🚁 Wznieś się dronem
            </button>
          </div>

          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {(Object.keys(SEASONS) as SeasonId[]).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSeason(id);
                  triggerWorldSteer(SEASONS[id].steer, SEASONS[id].label);
                }}
                style={{
                  border: '1px solid rgba(255,255,255,0.2)',
                  borderRadius: 999,
                  padding: '4px 9px',
                  background: season === id ? '#10b981' : 'rgba(255,255,255,0.08)',
                  color: season === id ? '#022c22' : '#d1fae5',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {SEASONS[id].label}
              </button>
            ))}

            {(Object.keys(TIMES) as TimeOfDayId[]).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setTimeOfDay(id);
                  triggerWorldSteer(TIMES[id].steer, TIMES[id].label);
                }}
                style={{
                  border: '1px solid rgba(255,255,255,0.2)',
                  borderRadius: 999,
                  padding: '4px 9px',
                  background: timeOfDay === id ? '#f59e0b' : 'rgba(255,255,255,0.08)',
                  color: timeOfDay === id ? '#0f172a' : '#fef3c7',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {TIMES[id].label}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!customSteer.trim()) return;
              triggerWorldSteer(customSteer.trim(), customSteer.trim());
              setCustomSteer('');
            }}
            style={{ display: 'flex', gap: 6 }}
          >
            <input
              value={customSteer}
              onChange={(e) => setCustomSteer(e.target.value)}
              placeholder="Wpisz zmianę na żywo (np. light a cozy fire in the fireplace / add heavy rain)..."
              style={{
                flex: 1,
                borderRadius: 10,
                border: '1px solid rgba(110, 231, 183, 0.35)',
                background: 'rgba(0,0,0,0.4)',
                color: '#fff',
                padding: '7px 10px',
                fontSize: 13,
              }}
            />
            <button
              type="submit"
              style={{
                border: 0,
                borderRadius: 10,
                padding: '0 14px',
                background: '#10b981',
                color: '#022c22',
                fontWeight: 800,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Zastosuj
            </button>
          </form>
        </div>
      )}

      {phase === 'setup' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <div style={{ fontSize: 11, color: '#99f6e4', marginBottom: 5, fontWeight: 700 }}>
              1. Projekt domu na działce nad jeziorem (otwarty taras → wejście do środka):
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(Object.keys(HOUSE_STYLES) as HouseStyle[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setHouseStyle(id)}
                  style={{
                    border: '1px solid rgba(110, 231, 183, 0.4)',
                    borderRadius: 10,
                    padding: '6px 10px',
                    background: houseStyle === id ? '#10b981' : 'rgba(255,255,255,0.07)',
                    color: houseStyle === id ? '#022c22' : '#ecfdf5',
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {HOUSE_STYLES[id].label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 11, color: '#99f6e4', marginBottom: 5, fontWeight: 700 }}>
                2. Startowa pora roku:
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {(Object.keys(SEASONS) as SeasonId[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSeason(id)}
                    style={{
                      border: '1px solid rgba(255,255,255,0.2)',
                      borderRadius: 999,
                      padding: '4px 9px',
                      background: season === id ? '#10b981' : 'rgba(255,255,255,0.08)',
                      color: season === id ? '#022c22' : '#d1fae5',
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {SEASONS[id].label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: '#99f6e4', marginBottom: 5, fontWeight: 700 }}>
                3. Pora dnia:
              </div>
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {(Object.keys(TIMES) as TimeOfDayId[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTimeOfDay(id)}
                    style={{
                      border: '1px solid rgba(255,255,255,0.2)',
                      borderRadius: 999,
                      padding: '4px 9px',
                      background: timeOfDay === id ? '#f59e0b' : 'rgba(255,255,255,0.08)',
                      color: timeOfDay === id ? '#0f172a' : '#fef3c7',
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {TIMES[id].label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: 11, color: '#99f6e4', marginBottom: 5, fontWeight: 700 }}>
                4. Bezpiecznik czasu i kosztu (auto-STOP):
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                {([20, 30, 45] as const).map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setBudgetSeconds(sec)}
                    style={{
                      border: '1px solid rgba(110, 231, 183, 0.4)',
                      borderRadius: 999,
                      padding: '5px 10px',
                      background: budgetSeconds === sec ? '#38bdf8' : 'rgba(255,255,255,0.08)',
                      color: budgetSeconds === sec ? '#082f49' : '#e0f2fe',
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    {sec}s (~{Math.round(sec * COST_PLN_PER_SEC)} zł)
                  </button>
                ))}
              </div>
            </div>

            <div style={{ flex: '1 1 200px' }}>
              <div style={{ fontSize: 11, color: '#99f6e4', marginBottom: 5, fontWeight: 700 }}>
                5. Opcjonalne zdjęcie działki (auto-kompresja pon. 40 KB):
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <label
                  style={{
                    border: '1px dashed rgba(110, 231, 183, 0.5)',
                    borderRadius: 8,
                    padding: '5px 10px',
                    fontSize: 11,
                    cursor: 'pointer',
                    background: 'rgba(255,255,255,0.05)',
                  }}
                >
                  {refImage ? `📷 ${refImage.kb} KB (${refImage.name.slice(0, 14)})` : '📷 Wybierz zdjęcie 16:9'}
                  <input type="file" accept="image/*" onChange={handleFileChange} style={{ display: 'none' }} />
                </label>
                {refImage && (
                  <button
                    type="button"
                    onClick={() => setRefImage(null)}
                    style={{
                      border: 0,
                      borderRadius: 8,
                      padding: '5px 8px',
                      background: 'rgba(239,68,68,0.25)',
                      color: '#fecaca',
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    Usuń
                  </button>
                )}
                <button
                  type="button"
                  onClick={onCleanCapture}
                  style={{
                    border: '1px solid rgba(255,255,255,0.2)',
                    borderRadius: 8,
                    padding: '5px 8px',
                    background: 'rgba(255,255,255,0.06)',
                    color: '#a7f3d0',
                    fontSize: 10.5,
                    cursor: 'pointer',
                  }}
                >
                  Czysty kadr mapy (6s)
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void startLiveSession()}
            style={{
              border: 0,
              borderRadius: 12,
              padding: '12px 16px',
              background: 'linear-gradient(135deg, #10b981, #0ea5e9)',
              color: '#022c22',
              fontWeight: 900,
              fontSize: 13.5,
              cursor: 'pointer',
              boxShadow: '0 8px 24px rgba(16, 185, 129, 0.35)',
            }}
          >
            ▶ URUCHOM SYMULACJĘ 3D NA ŻYWO (WebRTC · maks. {budgetSeconds}s / ~{maxCostPln} zł)
          </button>

          <div style={{ fontSize: 10.5, color: '#99f6e4', lineHeight: 1.4 }}>
            Na iPadzie wideo rusza wyciszone (wymóg Safari) — po pojawieniu się obrazu stuknij <strong>🔇 Włącz dźwięk</strong>. Jeśli obraz nie dotrze w 14 s, bezpiecznik sam zatrzyma sesję.
          </div>
        </div>
      )}

      <div
        style={{
          fontSize: 11,
          color: errorMsg ? '#fca5a5' : '#a7f3d0',
          background: errorMsg ? 'rgba(127, 29, 29, 0.35)' : 'rgba(255, 255, 255, 0.04)',
          padding: '6px 10px',
          borderRadius: 8,
        }}
      >
        {errorMsg ? `⚠ ${errorMsg}` : `${statusMsg}${diagText ? ` · ${diagText}` : ''}`}
      </div>
    </div>
  );
}
