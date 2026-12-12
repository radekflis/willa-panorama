'use client';

import React, { useEffect, useRef, useState } from 'react';
import { queryQuantumSmoke, type SmokeResponse } from '@/lib/sprytolupa/smokeClient';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { createPluginHost } from '@/lib/sprytolupa/pluginRegistry';
import { dzialkiXray, energiaNegatyw, naturaRelief } from '@/lib/sprytolupa/plugins/corePlugins';
import { mauritaniaMineralsPlugin } from '../../lib/sprytolupa/plugins/mauritaniaMinerals';
import { SprytolupaWalkthrough } from './sprytolupa-walkthrough';
import { configureMapWorker } from '@/lib/sprytolupa/map-worker';

export type IntentCategory = 'all' | 'dzialki' | 'energia' | 'natura';

export interface LupaPoint {
  id: string;
  label: string;
  category: Exclude<IntentCategory, 'all'>;
  x: number;
  y: number;
  actionType: 'layer' | 'link' | 'native';
  payload?: string;
}

interface SprytoLupaOverlayProps {
  mainMap: google.maps.Map;
  points?: LupaPoint[];
  onPointActivate?: (point: LupaPoint) => void;
  onMapTap?: (x: number, y: number) => void;
}

interface XrayResult {
  baseCrossIndex: number;
  totalLayersHit: number;
  synergyMultiplier?: number;
  layers: {
    layer_slug?: string;
    source_name: string;
    data_vintage: string | null;
    feature_count: number;
    category?: string;
    sample_names?: string[];
    caveat?: string | null;
  }[];
}

interface XrayRequest {
  lng: number;
  lat: number;
  radiusM: number;
}

interface AskMatch {
  name: string | null;
  commodity: string | null;
  country: string | null;
  layer_slug: string;
  lng: number;
  lat: number;
}

interface AskResult {
  matches: AskMatch[];
  target: { lng: number; lat: number; zoom: number } | null;
  summary: string;
  suggestedCommodities: string[];
}

const nearbyMatches = (matches: AskMatch[], target: { lng: number; lat: number }, radius: number) => matches.filter((match) => {
  const radians = Math.PI / 180;
  const deltaLat = (match.lat - target.lat) * radians;
  const deltaLng = (match.lng - target.lng) * radians;
  const distance = 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(
    Math.sin(deltaLat / 2) ** 2 + Math.cos(target.lat * radians) * Math.cos(match.lat * radians) * Math.sin(deltaLng / 2) ** 2,
  )));
  return distance <= radius;
});

const getDefaultPoints = (W: number, H: number): LupaPoint[] => [
  { id: 'p1', label: 'Działka 142/4 · 1.2 ha', category: 'dzialki', x: W * 0.28, y: H * 0.34, actionType: 'layer' },
  { id: 'p2', label: 'BESS 200 MW · GPZ', category: 'energia', x: W * 0.68, y: H * 0.38, actionType: 'layer' },
  { id: 'p3', label: 'Jezioro · Strefa NATURA', category: 'natura', x: W * 0.42, y: H * 0.66, actionType: 'native' },
  { id: 'p4', label: 'Działka 88/1 · Rolna', category: 'dzialki', x: W * 0.74, y: H * 0.68, actionType: 'link', payload: 'https://geoportal.gov.pl' },
  { id: 'p5', label: 'Linia 110 kV · Węzeł', category: 'energia', x: W * 0.24, y: H * 0.62, actionType: 'native' },
];

const pluginsByIntent = {
  dzialki: dzialkiXray,
  energia: energiaNegatyw,
  natura: naturaRelief,
};
const activePlugins = Object.values(pluginsByIntent);

function selectLensPlugin(host: ReturnType<typeof createPluginHost>, intent: IntentCategory) {
  const selected = intent === 'all' ? undefined : pluginsByIntent[intent];
  for (const plugin of activePlugins) {
    if (plugin !== selected) host.setEnabled(plugin.id, false);
  }
  if (selected) host.setEnabled(selected.id, true);
}

export default function SprytoLupaOverlay({
  mainMap,
  points,
  onPointActivate,
  onMapTap,
}: SprytoLupaOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dropRef = useRef<HTMLDivElement | null>(null);
  const dropShadowRef = useRef<HTMLDivElement | null>(null);
  const dropInnerRef = useRef<HTMLDivElement | null>(null);
  const dropLightRef = useRef<HTMLDivElement | null>(null);
  const lensContainerRef = useRef<HTMLDivElement | null>(null);
  const xrayPopoverRef = useRef<HTMLDivElement | null>(null);
  const xrayCardRef = useRef<HTMLElement | null>(null);
  const syncLensRef = useRef<(x: number, y: number, size: number) => void>(() => {});
  const centerDropRef = useRef<() => void>(() => {});
  const forceXrayRef = useRef<() => void>(() => {});
  const wormholeTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const wormholeActiveRef = useRef(false);
  const askControllerRef = useRef<AbortController | null>(null);
  const pluginHostRef = useRef<ReturnType<typeof createPluginHost> | null>(null);
  const lensPositionRef = useRef<{ lat: number; lng: number } | null>(null);
  const [walkthroughPoint, setWalkthroughPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [intent, setIntent] = useState<IntentCategory>('all');
  const [edgeMode, setEdgeMode] = useState(true);
  const [gyroState, setGyroState] = useState<'off' | 'on' | 'blocked'>('off');
  const [simLight, setSimLight] = useState(false);
  const [xrayResult, setXrayResult] = useState<XrayResult | null>(null);
  const [xrayPopoverOpen, setXrayPopoverOpen] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [askQuery, setAskQuery] = useState('');
  const [askFocused, setAskFocused] = useState(false);
  const [askBusy, setAskBusy] = useState(false);
  const [askResult, setAskResult] = useState<AskResult | null>(null);
  const [smokeResult, setSmokeResult] = useState<SmokeResponse | null>(null);
  const [foilOpen, setFoilOpen] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [wormholePhase, setWormholePhase] = useState<'idle' | 'exit' | 'enter'>('idle');

  const intentRef = useRef(intent);
  const edgeModeRef = useRef(edgeMode);
  const simLightRef = useRef(simLight);
  const pointsRef = useRef<LupaPoint[]>(points ?? []);
  const pointsPropRef = useRef(points);
  pointsPropRef.current = points;

  useEffect(() => { intentRef.current = intent; }, [intent]);
  useEffect(() => { edgeModeRef.current = edgeMode; }, [edgeMode]);
  useEffect(() => { simLightRef.current = simLight; }, [simLight]);
  useEffect(() => () => askControllerRef.current?.abort(), []);
  useEffect(() => () => { wormholeTimersRef.current.forEach(clearTimeout); }, []);
  useEffect(() => {
    if (!xrayPopoverOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!xrayPopoverRef.current?.contains(event.target as Node) && !xrayCardRef.current?.contains(event.target as Node)) setXrayPopoverOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setXrayPopoverOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [xrayPopoverOpen]);
  useEffect(() => {
    if (points && points.length > 0) pointsRef.current = points;
  }, [points]);

  const gyroRef = useRef({ beta: 35, gamma: 0, active: false, hasEvent: false });

  useEffect(() => {
    const container = lensContainerRef.current;
    const center = mainMap.getCenter();
    const mainZoom = mainMap.getZoom();
    if (!container || !center || mainZoom === undefined) {
      console.error('Nie udało się uruchomić mapy soczewki: brak kontenera lub widoku mapy.');
      return;
    }

    configureMapWorker();
    const lensMap = new maplibregl.Map({
      container,
      center: [center.lng(), center.lat()],
      zoom: Math.max(0, mainZoom - 1),
      bearing: mainMap.getHeading() ?? 0,
      pitch: mainMap.getTilt() ?? 0,
      maxPitch: 85,
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
      style: {
        version: 8,
        sources: {},
        layers: [],
      },
    });
    let pluginHost: ReturnType<typeof createPluginHost> | undefined;
    lensMap.on('error', (event) => console.error('Błąd mapy soczewki:', event.error));
    lensMap.on('load', () => {
      pluginHost = createPluginHost(lensMap, [...activePlugins, mauritaniaMineralsPlugin]);
      pluginHostRef.current = pluginHost;
      selectLensPlugin(pluginHost, intentRef.current);
      const position = lensMap.getCenter();
      pluginHost.onViewportChange({ lng: position.lng, lat: position.lat, zoom: lensMap.getZoom() });
    });
    const projectionOverlay = new google.maps.OverlayView();
    let x = window.innerWidth / 2;
    let y = window.innerHeight / 2;
    let size = 0;
    let lastView: { lng: number; lat: number; zoom: number; bearing: number; pitch: number } | null = null;
    let xrayTimer: ReturnType<typeof setTimeout> | undefined;
    let xrayController: AbortController | undefined;

    const synchronize = () => {
      const projection = projectionOverlay.getProjection();
      const zoom = mainMap.getZoom();
      if (!projection || zoom === undefined) return;
      const rect = mainMap.getDiv().getBoundingClientRect();
      const position = projection.fromContainerPixelToLatLng(
        new google.maps.Point(x - rect.left, y - rect.top)
      );
      if (!position) return;
      const view = {
        lng: position.lng(),
        lat: position.lat(),
        zoom: Math.max(0, zoom - 1),
        bearing: mainMap.getHeading() ?? 0,
        pitch: mainMap.getTilt() ?? 0,
      };
      lensPositionRef.current = { lat: view.lat, lng: view.lng };
      if (lastView && lastView.lng === view.lng && lastView.lat === view.lat &&
          lastView.zoom === view.zoom && lastView.bearing === view.bearing && lastView.pitch === view.pitch) return;
      if (!lastView || lastView.lng !== view.lng || lastView.lat !== view.lat || lastView.zoom !== view.zoom) {
        clearTimeout(xrayTimer);
        xrayController?.abort();
        xrayController = undefined;
        setXrayResult(null);
        xrayTimer = setTimeout(async () => {
          const controller = new AbortController();
          xrayController = controller;
          try {
            const response = await fetch('/api/sprytolupa/xray', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                lng: view.lng,
                lat: view.lat,
                radiusM: Math.round(Math.max(500, Math.min(150000, 12000000 / Math.pow(2, view.zoom)))),
              } satisfies XrayRequest),
              signal: controller.signal,
            });
            if (!response.ok) return;
            const result = await response.json();
            if (!controller.signal.aborted && result.postgisConnected &&
                typeof result.data?.baseCrossIndex === 'number' && Number.isFinite(result.data.baseCrossIndex) &&
                typeof result.data?.totalLayersHit === 'number' && Array.isArray(result.data?.layers)) {
              setXrayResult(result.data);
            }
          } catch {
            if (!controller.signal.aborted) setXrayResult(null);
          }
        }, 600);
      }
      lensMap.jumpTo({ center: [view.lng, view.lat], zoom: view.zoom, bearing: view.bearing, pitch: view.pitch });
      lastView = view;
      pluginHost?.onViewportChange({ lng: view.lng, lat: view.lat, zoom: view.zoom });
    };

    projectionOverlay.onAdd = () => {};
    projectionOverlay.draw = synchronize;
    projectionOverlay.onRemove = () => {};
    projectionOverlay.setMap(mainMap);
    syncLensRef.current = (nextX, nextY, nextSize) => {
      x = nextX;
      y = nextY;
      if (size !== nextSize) {
        size = nextSize;
        lensMap.resize();
      }
      synchronize();
    };
    forceXrayRef.current = () => {
      lastView = null;
      synchronize();
    };

    const listeners = [
      mainMap.addListener('bounds_changed', synchronize),
      mainMap.addListener('center_changed', synchronize),
      mainMap.addListener('zoom_changed', synchronize),
      mainMap.addListener('heading_changed', synchronize),
      mainMap.addListener('tilt_changed', synchronize),
    ];

    return () => {
      lensPositionRef.current = null;
      clearTimeout(xrayTimer);
      xrayController?.abort();
      syncLensRef.current = () => {};
      forceXrayRef.current = () => {};
      listeners.forEach((listener) => listener.remove());
      projectionOverlay.setMap(null);
      pluginHostRef.current = null;
      pluginHost?.destroy();
      lensMap.remove();
    };
  }, [mainMap]);

  const enableGyro = async () => {
    try {
      const DME = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof DME?.requestPermission === 'function') {
        const res = await DME.requestPermission();
        if (res !== 'granted') {
          setGyroState('blocked');
          return;
        }
      }
      gyroRef.current.active = true;
      gyroRef.current.hasEvent = false;
      setGyroState('on');
      setTimeout(() => {
        if (!gyroRef.current.hasEvent) setGyroState('blocked');
      }, 900);
    } catch {
      setGyroState('blocked');
    }
  };

  const flyTo = (target: { lng: number; lat: number; zoom: number }) => {
    mainMap.panTo({ lng: target.lng, lat: target.lat });
    mainMap.setZoom(target.zoom);
    centerDropRef.current();
  };

  const searchAsk = async (query: string, nearby?: { lng: number; lat: number; zoom: number; previous: AskMatch[] }) => {
    if (!query.trim()) return;
    askControllerRef.current?.abort();
    const controller = new AbortController();
    askControllerRef.current = controller;
    if (!nearby) setAskQuery(query);
    setAskBusy(true);
    setAskError(null);
    setAskResult(null);
    setSmokeResult(null);
    try {
      const askRes = await fetch('/api/sprytolupa/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
        signal: controller.signal,
      }).then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'Wyszukiwanie jest niedostępne.');
        return j as AskResult;
      }).catch(() => ({ matches: [], target: null, summary: '', suggestedCommodities: [] } as AskResult));

      if (controller.signal.aborted) return;

      const bounds = mainMap.getBounds();
      const sw = bounds?.getSouthWest();
      const ne = bounds?.getNorthEast();
      const target = askRes.target;
      const bbox: [number, number, number, number] = target
        ? [target.lng - 0.6, target.lat - 0.6, target.lng + 0.6, target.lat + 0.6]
        : sw && ne
          ? [sw.lng(), sw.lat(), ne.lng(), ne.lat()]
          : [16.4, 50.8, 17.2, 51.3];

      const smoke = await queryQuantumSmoke(bbox, query).catch(() => null);
      if (controller.signal.aborted) return;
      if (smoke) {
        setSmokeResult(smoke);
        if (smoke.data.features.length > 0) setFoilOpen(true);
      }

      const smokeMatches: AskMatch[] = (smoke?.data?.features ?? []).map((feat) => ({
        name: feat.properties.title,
        commodity: feat.properties.source_title,
        country: null,
        layer_slug: feat.properties.source_id,
        lng: feat.geometry.coordinates[0],
        lat: feat.geometry.coordinates[1],
      }));

      const result: AskResult = {
        ...askRes,
        matches: [...askRes.matches, ...smokeMatches],
        suggestedCommodities: [
          ...askRes.suggestedCommodities,
          ...(smoke?.rubyKeywords ?? []),
        ],
      };
      if (nearby) {
        const lensZoom = Math.max(1, nearby.zoom - 0.5);
        const radius = Math.round(Math.max(500, Math.min(150000, 12000000 / Math.pow(2, lensZoom))));
        const matches = nearbyMatches([...nearby.previous, ...result.matches], nearby, radius).filter((match, index, all) =>
          all.findIndex((item) => item.layer_slug === match.layer_slug && item.lng === match.lng && item.lat === match.lat && item.name === match.name) === index,
        );
        const suggestedCommodities = [...new Set(matches.flatMap((match) =>
          (match.commodity ?? '').split(/[,;|]/).map((value) => value.trim()).filter(Boolean),
        ))];
        setAskResult({ ...result, matches, suggestedCommodities });
      } else {
        setAskResult(result as AskResult);
        if (result.matches.length > 0 && result.target) flyTo(result.target);
      }
    } catch (error) {
      if (!controller.signal.aborted) setAskError(error instanceof Error ? error.message : 'Wyszukiwanie jest niedostępne.');
    } finally {
      if (!controller.signal.aborted) setAskBusy(false);
    }
  };

  const keywords: { label: string; match: AskMatch }[] = [];
  const keywordNames = new Set<string>();
  const addKeyword = (label: string | null, match: AskMatch) => {
    const name = label?.trim();
    if (!name || keywordNames.has(name.toLocaleLowerCase()) || keywords.length >= 5) return;
    keywordNames.add(name.toLocaleLowerCase());
    keywords.push({ label: name, match });
  };
  askResult?.suggestedCommodities.forEach((commodity) => {
    const match = askResult.matches.find((item) => (item.commodity ?? '').split(/[,;|]/).some((value) => value.trim().toLocaleLowerCase() === commodity.trim().toLocaleLowerCase()));
    if (match) addKeyword(commodity, match);
  });
  askResult?.matches.forEach((match) => addKeyword(match.name, match));

  const startWormhole = (match: AskMatch) => {
    if (wormholeActiveRef.current) return;
    wormholeActiveRef.current = true;
    setWormholePhase('exit');
    wormholeTimersRef.current = [setTimeout(() => {
      const target = { lng: match.lng, lat: match.lat, zoom: 10 };
      flyTo(target);
      forceXrayRef.current();
      void searchAsk(match.country || askQuery, { ...target, previous: askResult?.matches ?? [match] });
      wormholeTimersRef.current.push(setTimeout(() => {
        setWormholePhase('enter');
        wormholeTimersRef.current.push(setTimeout(() => {
          setWormholePhase('idle');
          wormholeActiveRef.current = false;
          wormholeTimersRef.current = [];
        }, 350));
      }, 100));
    }, 300)];
  };

  useEffect(() => {
    const onOrient = (e: DeviceOrientationEvent) => {
      if (!gyroRef.current.active) return;
      if (e.beta !== null && e.gamma !== null) {
        gyroRef.current.hasEvent = true;
        gyroRef.current.beta = e.beta;
        gyroRef.current.gamma = e.gamma;
      }
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const dropElement = dropRef.current;
    if (!canvas || !dropElement) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let W = window.innerWidth;
    let H = window.innerHeight;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.floor(W * dpr);
      canvas.height = Math.floor(H * dpr);
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!pointsPropRef.current || pointsPropRef.current.length === 0) {
        pointsRef.current = getDefaultPoints(W, H);
      }
    };
    resize();
    window.addEventListener('resize', resize);

    const getBaseRadius = () => (W < 640 ? 50 : 78);

    const drop = {
      x: W * 0.5,
      y: H * 0.5,
      vx: 0,
      vy: 0,
      r: getBaseRadius(),
      targetX: null as number | null,
      targetY: null as number | null,
      dragging: false,
      pointerId: -1,
      lastX: 0,
      lastY: 0,
      downTime: 0,
      downX: 0,
      downY: 0,
      indentStrength: 0,
      indentAngle: Math.PI * 0.5,
      lockedPoint: null as LupaPoint | null,
      activeLayerPoint: null as LupaPoint | null,
      measureRingPoint: null as LupaPoint | null,
    };

    centerDropRef.current = () => {
      drop.dragging = false;
      drop.pointerId = -1;
      drop.x = window.innerWidth / 2;
      drop.y = window.innerHeight / 2;
      drop.targetX = drop.x;
      drop.targetY = drop.y;
      drop.vx = 0;
      drop.vy = 0;
      syncLensRef.current(drop.x, drop.y, drop.r * 2);
    };

    let animId = 0;
    let t = 0;

    const computeSigmaA = (p: LupaPoint, dist: number, r: number) => {
      const currentIntent = intentRef.current;
      const intentMatch =
        currentIntent === 'all' ? 0.78 : p.category === currentIntent ? 1.0 : 0.18;
      const proximity = Math.max(0, 1 - dist / (r * 2.4));
      const speed = Math.hypot(drop.vx, drop.vy);
      const calmFactor = Math.max(0.25, 1 - speed / 28);
      const raw = intentMatch * 0.58 + proximity * 0.32 + calmFactor * 0.1;
      return Math.min(1, Math.max(0, raw * intentMatch + proximity * 0.25));
    };

    const triggerPointAction = (pt: LupaPoint) => {
      if (onPointActivate) {
        onPointActivate(pt);
      }
      if (pt.actionType === 'layer') {
        drop.activeLayerPoint = drop.activeLayerPoint?.id === pt.id ? null : pt;
        setStatusMsg(`WARSTWA: ${pt.label}`);
      } else if (pt.actionType === 'native') {
        drop.measureRingPoint = drop.measureRingPoint?.id === pt.id ? null : pt;
        setStatusMsg(`POMIAR 100m/250m: ${pt.label}`);
      } else if (pt.actionType === 'link') {
        setStatusMsg(`LINK: ${pt.label}`);
        if (pt.payload) window.open(pt.payload, '_blank', 'noopener,noreferrer');
      }
      setTimeout(() => setStatusMsg(null), 2600);
    };

    let multiTouchActive = false;
    const onPointerDown = (e: PointerEvent) => {
      if ((e.target as Element).closest('input, button, form')) return;
      if (drop.dragging || multiTouchActive) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      drop.downTime = performance.now();
      drop.downX = px;
      drop.downY = py;
      drop.dragging = true;
      drop.pointerId = e.pointerId;
      drop.targetX = null;
      drop.targetY = null;
      drop.lastX = px;
      drop.lastY = py;
      drop.indentAngle = Math.atan2(py - drop.y, px - drop.x);
      drop.indentStrength = 0.7;
      dropElement.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!drop.dragging || e.pointerId !== drop.pointerId) return;
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      const dx = px - drop.lastX;
      const dy = py - drop.lastY;

      const desiredX = px;
      const desiredY = edgeModeRef.current ? py - drop.r * 0.96 : py;

      drop.vx = (desiredX - drop.x) * 0.34 + dx * 0.45;
      drop.vy = (desiredY - drop.y) * 0.34 + dy * 0.45;
      drop.x += drop.vx;
      drop.y += drop.vy;

      drop.lastX = px;
      drop.lastY = py;
      drop.indentAngle = Math.atan2(py - drop.y, px - drop.x);
      drop.indentStrength = Math.min(1, drop.indentStrength + 0.22);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!drop.dragging || e.pointerId !== drop.pointerId) return;
      const elapsed = performance.now() - drop.downTime;
      const moved = Math.hypot(drop.lastX - drop.downX, drop.lastY - drop.downY);

      if (e.type === 'pointerup' && elapsed < 260 && moved < 10 && drop.lockedPoint) {
        triggerPointAction(drop.lockedPoint);
      } else if (e.type === 'pointerup') {
        drop.vx *= 1.18;
        drop.vy *= 1.18;
      }

      drop.dragging = false;
      drop.pointerId = -1;
    };

    const pinchProjection = new google.maps.OverlayView();
    pinchProjection.onAdd = () => {};
    pinchProjection.draw = () => {};
    pinchProjection.onRemove = () => {};
    pinchProjection.setMap(mainMap);
    let pinch: { distance: number; zoom: number; anchor: google.maps.LatLng; gestureHandling: string | undefined } | null = null;
    let mapTap: { id: number; x: number; y: number; time: number } | null = null;
    const onMapTouchStart = (event: TouchEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-sprytolupa-walkthrough]')) return;
      if (event.touches.length > 1) {
        multiTouchActive = true;
        mapTap = null;
        const touchesDrop = Array.from(event.touches).some((touch) => dropElement.contains(touch.target as Node));
        if (drop.dragging || touchesDrop) {
          const pointerId = drop.pointerId;
          drop.dragging = false;
          drop.pointerId = -1;
          drop.vx = 0;
          drop.vy = 0;
          drop.targetX = null;
          drop.targetY = null;
          if (pointerId !== -1 && dropElement.hasPointerCapture(pointerId)) dropElement.releasePointerCapture(pointerId);
          const first = event.touches[0];
          const second = event.touches[1];
          const rect = mainMap.getDiv().getBoundingClientRect();
          const midpoint = new google.maps.Point((first.clientX + second.clientX) / 2 - rect.left, (first.clientY + second.clientY) / 2 - rect.top);
          const anchor = pinchProjection.getProjection()?.fromContainerPixelToLatLng(midpoint);
          const zoom = mainMap.getZoom();
          const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
          if (anchor && zoom !== undefined && distance > 0) {
            pinch = { distance, zoom, anchor, gestureHandling: mainMap.get('gestureHandling') as string | undefined };
            mainMap.setOptions({ gestureHandling: 'none' });
          }
        }
        return;
      }
      if (event.touches.length !== 1 || !mainMap.getDiv().contains(event.target as Node)) {
        mapTap = null;
        return;
      }
      const target = event.target as Element;
      if (target.closest('button, a, input, select, textarea, [role="button"]')) return;
      const touch = event.touches[0];
      mapTap = { id: touch.identifier, x: touch.clientX, y: touch.clientY, time: performance.now() };
    };
    const onMapTouchMove = (event: TouchEvent) => {
      if (!mapTap) return;
      const touch = Array.from(event.touches).find((item) => item.identifier === mapTap?.id);
      if (event.touches.length !== 1 || !touch || Math.hypot(touch.clientX - mapTap.x, touch.clientY - mapTap.y) > 8) mapTap = null;
    };
    const onPinchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length < 2) return;
      if (event.cancelable) event.preventDefault();
      const first = event.touches[0];
      const second = event.touches[1];
      const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
      if (distance <= 0) return;
      const minZoom = mainMap.get('minZoom') ?? 0;
      const maxZoom = mainMap.get('maxZoom') ?? 22;
      mainMap.setZoom(Math.max(minZoom, Math.min(maxZoom, pinch.zoom + Math.log2(distance / pinch.distance))));
      const projection = pinchProjection.getProjection();
      const center = mainMap.getCenter();
      if (!projection || !center) return;
      const anchorPoint = projection.fromLatLngToContainerPixel(pinch.anchor);
      const centerPoint = projection.fromLatLngToContainerPixel(center);
      if (!anchorPoint || !centerPoint) return;
      const rect = mainMap.getDiv().getBoundingClientRect();
      const midpointX = (first.clientX + second.clientX) / 2 - rect.left;
      const midpointY = (first.clientY + second.clientY) / 2 - rect.top;
      const nextCenter = projection.fromContainerPixelToLatLng(new google.maps.Point(centerPoint.x + anchorPoint.x - midpointX, centerPoint.y + anchorPoint.y - midpointY));
      if (nextCenter) mainMap.setCenter(nextCenter);
    };
    const onMapTouchEnd = (event: TouchEvent) => {
      if (event.touches.length === 0) {
        multiTouchActive = false;
        if (pinch) mainMap.setOptions({ gestureHandling: pinch.gestureHandling });
        pinch = null;
      }
      if (!mapTap) return;
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === mapTap?.id);
      if (touch && event.type === 'touchend' && event.touches.length === 0 && performance.now() - mapTap.time < 250 &&
          Math.hypot(touch.clientX - mapTap.x, touch.clientY - mapTap.y) <= 8) {
        const rect = canvas.getBoundingClientRect();
        drop.targetX = touch.clientX - rect.left;
        drop.targetY = touch.clientY - rect.top;
        onMapTap?.(drop.targetX, drop.targetY);
      }
      mapTap = null;
    };

    dropElement.addEventListener('pointerdown', onPointerDown);
    dropElement.addEventListener('pointermove', onPointerMove);
    dropElement.addEventListener('pointerup', onPointerUp);
    dropElement.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('touchstart', onMapTouchStart, { passive: true, capture: true });
    window.addEventListener('touchmove', onMapTouchMove, { passive: true, capture: true });
    window.addEventListener('touchmove', onPinchMove, { passive: false, capture: true });
    window.addEventListener('touchend', onMapTouchEnd, { passive: true, capture: true });
    window.addEventListener('touchcancel', onMapTouchEnd, { passive: true, capture: true });

    const loop = () => {
      t += 0.032;
      drop.r = getBaseRadius();

      if (!drop.dragging) {
        drop.indentStrength *= 0.84;

        if (drop.targetX !== null && drop.targetY !== null) {
          const dx = drop.targetX - drop.x;
          const dy = drop.targetY - drop.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 0.8 && Math.hypot(drop.vx, drop.vy) < 0.2) {
            drop.x = drop.targetX;
            drop.y = drop.targetY;
            drop.vx = 0;
            drop.vy = 0;
          } else {
            drop.vx += dx * 0.022;
            drop.vy += dy * 0.022;
            drop.vx *= 0.86;
            drop.vy *= 0.86;
          }
        } else {
          if (gyroRef.current.active && gyroRef.current.hasEvent) {
            drop.vx += (gyroRef.current.gamma || 0) * 0.015;
            drop.vy += ((gyroRef.current.beta || 35) - 35) * 0.015;
          }
          drop.vx *= 0.945;
          drop.vy *= 0.945;
        }

        let bestPoint: LupaPoint | null = null;
        let bestSigma = 0;

        for (const p of pointsRef.current) {
          const d = Math.hypot(p.x - drop.x, p.y - drop.y);
          if (d < drop.r * 2.2) {
            const s = computeSigmaA(p, d, drop.r);
            if (s > bestSigma) {
              bestSigma = s;
              bestPoint = p;
            }
          }
        }

        if (bestPoint && bestSigma > 0.52) {
          const dx = bestPoint.x - drop.x;
          const dy = bestPoint.y - drop.y;
          const pull = (bestSigma - 0.5) * 0.14;
          if (drop.targetX === null) {
            drop.vx = drop.vx * (1 - pull * 1.8) + dx * pull * 0.35;
            drop.vy = drop.vy * (1 - pull * 1.8) + dy * pull * 0.35;
          }
          drop.lockedPoint = Math.hypot(dx, dy) < drop.r * 0.85 ? bestPoint : null;
        } else {
          drop.lockedPoint = null;
        }

        drop.x += drop.vx;
        drop.y += drop.vy;

        if (drop.targetX === null) {
          const pad = drop.r + 12;
          if (drop.x < pad) { drop.x = pad; drop.vx *= -0.45; }
          if (drop.x > W - pad) { drop.x = W - pad; drop.vx *= -0.45; }
          if (drop.y < pad) { drop.y = pad; drop.vy *= -0.45; }
          if (drop.y > H - pad) { drop.y = H - pad; drop.vy *= -0.45; }
        }

      }

      ctx.clearRect(0, 0, W, H);

      // Aktywna warstwa / pierścień pomiarowy na mapie
      if (drop.activeLayerPoint) {
        const p = drop.activeLayerPoint;
        ctx.save();
        ctx.beginPath();
        ctx.rect(p.x - 42, p.y - 28, 84, 56);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.18)';
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      if (drop.measureRingPoint) {
        const p = drop.measureRingPoint;
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(14, 165, 233, 0.85)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 55, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 110, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Punkty orientacyjne (delikatne kropki)
      for (const p of pointsRef.current) {
        const matched = intentRef.current === 'all' || p.category === intentRef.current;
        ctx.beginPath();
        ctx.arc(p.x, p.y, matched ? 5.5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = matched ? 'rgba(16, 185, 129, 0.9)' : 'rgba(100, 116, 139, 0.45)';
        ctx.fill();
      }

      const velocity = Math.hypot(drop.vx, drop.vy);
      const angle = Math.atan2(drop.vy, drop.vx);
      const stretch = velocity < 0.2 ? 0 : Math.min(velocity * 0.012, 0.35);
      const scaleX = 1 + stretch;
      const scaleY = 1 - stretch * 0.45;
      const size = drop.r * 2;

      const lightAngle = simLightRef.current
        ? t * 0.7
        : gyroRef.current.hasEvent
          ? Math.atan2(gyroRef.current.beta - 35, gyroRef.current.gamma)
          : -Math.PI * 0.72;

      if (dropRef.current && dropInnerRef.current && dropLightRef.current) {
        dropRef.current.style.width = `${size}px`;
        dropRef.current.style.height = `${size}px`;
        dropRef.current.style.transform = `translate3d(${drop.x - size / 2}px, ${drop.y - size / 2}px, 0) rotate(${angle}rad) scale(${scaleX}, ${scaleY})`;
        dropRef.current.style.visibility = 'visible';
        dropInnerRef.current.style.transform = `rotate(${-angle}rad)`;
        dropLightRef.current.style.transform = `rotate(${lightAngle + Math.PI * 0.72}rad)`;
        syncLensRef.current(drop.x, drop.y, size);
      }

      if (dropShadowRef.current) {
        dropShadowRef.current.style.width = `${size}px`;
        dropShadowRef.current.style.height = `${size}px`;
        dropShadowRef.current.style.transform = `translate3d(${drop.x - size / 2}px, ${drop.y - size / 2}px, 0)`;
        dropShadowRef.current.style.visibility = 'visible';
      }

      animId = requestAnimationFrame(loop);
    };

    animId = requestAnimationFrame(loop);

    return () => {
      centerDropRef.current = () => {};
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', resize);
      dropElement.removeEventListener('pointerdown', onPointerDown);
      dropElement.removeEventListener('pointermove', onPointerMove);
      dropElement.removeEventListener('pointerup', onPointerUp);
      dropElement.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('touchstart', onMapTouchStart, true);
      window.removeEventListener('touchmove', onMapTouchMove, true);
      window.removeEventListener('touchmove', onPinchMove, true);
      window.removeEventListener('touchend', onMapTouchEnd, true);
      window.removeEventListener('touchcancel', onMapTouchEnd, true);
      if (pinch) mainMap.setOptions({ gestureHandling: pinch.gestureHandling });
      pinchProjection.setMap(null);
    };
  }, [mainMap, onMapTap, onPointActivate]);

  const pillStyle: React.CSSProperties = {
    pointerEvents: 'auto',
    position: 'fixed',
    left: '50%',
    transform: 'translateX(-50%)',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '6px 12px',
    borderRadius: 9999,
    background: 'rgba(255,255,255,0.88)',
    backdropFilter: 'blur(10px)',
    border: '1px solid rgba(226,232,240,0.9)',
    boxShadow: '0 4px 14px rgba(15,23,42,0.08)',
    fontSize: 12,
    fontFamily: 'system-ui, sans-serif',
    zIndex: 50,
  };

  const btnStyle = (active: boolean): React.CSSProperties => ({
    border: 'none',
    borderRadius: 9999,
    padding: '4px 10px',
    cursor: 'pointer',
    fontWeight: 600,
    fontSize: 12,
    background: active ? '#0f172a' : 'rgba(241,245,249,0.9)',
    color: active ? '#ffffff' : '#334155',
  });

  return (
    <div
      onContextMenu={(e) => e.preventDefault()}
      style={{ position: 'fixed', inset: 0, zIndex: 40, pointerEvents: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', touchAction: 'none' }}
    >
      <div
        ref={dropShadowRef}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          visibility: 'hidden',
          pointerEvents: 'none',
          borderRadius: '50%',
          boxShadow: xrayResult && xrayResult.totalLayersHit > 0
            ? '0 12px 24px rgba(0, 0, 0, 0.35), 0 0 12px 3px rgba(123, 173, 91, 0.38), 0 0 20px 4px rgba(208, 170, 83, 0.22)'
            : '0 12px 24px rgba(0, 0, 0, 0.35)',
          opacity: wormholePhase === 'exit' ? 0 : 1,
          transition: `box-shadow 350ms ease, opacity ${wormholePhase === 'exit' ? 300 : 350}ms ease-in-out`,
        }}
      />
      <div
        ref={dropRef}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          zIndex: 0,
          visibility: 'hidden',
          pointerEvents: 'auto',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
          touchAction: 'none',
          border: 0,
          borderRadius: '50%',
          overflow: 'hidden',
        }}
      >
        <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', overflow: 'hidden', backdropFilter: 'contrast(1.24) saturate(1.42) brightness(0.88)', WebkitBackdropFilter: 'contrast(1.24) saturate(1.42) brightness(0.88)', boxShadow: 'inset 0 -10px 18px rgba(1, 12, 2, 0.92), inset 0 6px 12px rgba(1, 14, 2, 0.65)', transform: wormholePhase === 'exit' ? 'scale(0.05) rotate(540deg)' : 'scale(1) rotate(0deg)', opacity: wormholePhase === 'exit' ? 0 : 1, transition: wormholePhase === 'idle' ? 'none' : `transform ${wormholePhase === 'exit' ? 300 : 350}ms ease-in-out, opacity ${wormholePhase === 'exit' ? 300 : 350}ms ease-in-out` }}>
        <div ref={dropInnerRef} style={{ position: 'absolute', inset: 0 }}>
          <div
            ref={lensContainerRef}
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              filter: 'brightness(1.14) contrast(1.06) saturate(1.08)',
            }}
          />
          <div style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            background: 'radial-gradient(circle at center, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0.04) 55%, transparent 80%)',
          }} />
          <div
            ref={dropLightRef}
            style={{
              position: 'absolute',
              inset: 0,
              backdropFilter: 'contrast(1.24) saturate(1.42) brightness(0.88)',
              WebkitBackdropFilter: 'contrast(1.24) saturate(1.42) brightness(0.88)',
              background: 'linear-gradient(180deg, rgba(1, 18, 3, 0.88) 0%, rgba(16, 84, 22, 0.42) 14%, rgba(190, 245, 195, 0.22) 21%, rgba(22, 98, 26, 0.34) 30%, rgba(12, 74, 18, 0.46) 62%, rgba(4, 34, 7, 0.82) 86%, rgba(1, 16, 3, 0.95) 100%), linear-gradient(90deg, rgba(1, 18, 3, 0.72) 0%, transparent 12%, transparent 88%, rgba(1, 18, 3, 0.78) 100%)',
            }}
          />
          <div style={{ position: 'absolute', inset: '18% 14%', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 2, fontFamily: 'system-ui, sans-serif', pointerEvents: 'none' }}>
            <form onSubmit={(event) => { event.preventDefault(); void searchAsk(askQuery); }} onPointerDown={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()} style={{ position: 'relative', width: '100%', pointerEvents: 'auto', touchAction: 'manipulation' }}>
              {!askQuery && !askFocused && <div aria-hidden="true" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', gap: 3, pointerEvents: 'none', color: 'rgba(255,255,255,0.8)', fontSize: 10, textShadow: '0 1px 3px #000', whiteSpace: 'nowrap' }}><span className="animate-pulse" style={{ color: '#fff', fontWeight: 700 }}>|</span> Zapytaj...</div>}
              <input aria-label="Zapytaj lupę" value={askQuery} onChange={(event) => setAskQuery(event.target.value)} onFocus={() => setAskFocused(true)} onBlur={() => setAskFocused(false)} maxLength={200} style={{ boxSizing: 'border-box', width: '100%', minWidth: 0, height: 18, padding: 0, border: 0, outline: 0, background: 'transparent', color: '#fff', textShadow: '0 1px 3px #000', fontSize: 16, userSelect: 'text', WebkitUserSelect: 'text', pointerEvents: 'auto' }} />
            </form>
            {keywords.length > 0 && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 2, pointerEvents: 'auto' }}>
              {keywords.map(({ label, match }) => <button key={label.toLocaleLowerCase()} type="button" title={label} onPointerDown={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()} onClick={() => startWormhole(match)} style={{ minWidth: 0, height: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', border: '1px solid rgba(255, 110, 125, 0.45)', borderRadius: 3, padding: '0 3px', background: 'rgba(155, 17, 30, 0.72)', backdropFilter: 'blur(4px)', WebkitBackdropFilter: 'blur(4px)', color: '#fff', textShadow: '0 1px 2px #3d0007', fontSize: 9, lineHeight: '10px', cursor: 'pointer', touchAction: 'manipulation' }}>{label}</button>)}
            </div>}
            {smokeResult && smokeResult.live_super_sum > 0 && !askBusy && <button type="button" onPointerDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()} onClick={() => setFoilOpen((v) => !v)} style={{ border: 0, padding: '1px 4px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.38)', color: '#ecfdf5', fontSize: 8, lineHeight: 1.2, textShadow: '0 1px 2px #000', whiteSpace: 'nowrap', pointerEvents: 'auto', cursor: 'pointer' }}>Σ! {smokeResult.live_super_sum} · {smokeResult.resolved_points_count} pkt {foilOpen ? '▾' : '▴'}</button>}
            {(askBusy || askError || (askResult && !askResult.matches.length)) && <div role="status" style={{ color: '#fff', fontSize: 9, lineHeight: 1.1, textShadow: '0 1px 3px #000', overflow: 'hidden', maxHeight: 22 }}>{askBusy ? 'Szukam...' : askError ?? 'Brak trafień'}</div>}
          </div>
        </div>
        </div>
      </div>
      {foilOpen && smokeResult && smokeResult.data.features.length > 0 && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: '50%',
            bottom: 62,
            transform: 'translateX(-50%)',
            width: 'min(92vw, 420px)',
            maxHeight: '38vh',
            overflowY: 'auto',
            zIndex: 45,
            borderRadius: 16,
            padding: '10px 12px',
            background: 'linear-gradient(135deg, rgba(6, 46, 36, 0.88), rgba(55, 12, 26, 0.86))',
            border: '1px solid rgba(52, 211, 153, 0.5)',
            boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            color: '#f8fafc',
            fontFamily: 'system-ui, sans-serif',
            pointerEvents: 'auto',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#6ee7b7' }}>
              Dym Kwantowy · Σ! {smokeResult.live_super_sum} ({smokeResult.resolved_points_count} pkt · {smokeResult.responding_sources_count} źr.)
            </div>
            <button
              type="button"
              onClick={() => setFoilOpen(false)}
              style={{ border: 0, background: 'rgba(255,255,255,0.12)', color: '#fff', borderRadius: 6, padding: '2px 7px', fontSize: 12, cursor: 'pointer' }}
            >
              ✕
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {smokeResult.data.features.slice(0, 15).map((feat, idx) => {
              const [lng, lat] = feat.geometry.coordinates;
              const attrs = Object.entries(feat.properties.attributes || {})
                .filter(([, v]) => v != null && String(v).trim() !== '')
                .slice(0, 3);
              return (
                <button
                  key={`${feat.properties.source_id}-${idx}`}
                  type="button"
                  onClick={() => {
                    mainMap.panTo({ lat, lng });
                    if ((mainMap.getZoom() ?? 6) < 10) mainMap.setZoom(10);
                  }}
                  style={{
                    textAlign: 'left',
                    border: '1px solid rgba(255,255,255,0.16)',
                    borderRadius: 10,
                    padding: '7px 9px',
                    background: 'rgba(255,255,255,0.07)',
                    color: '#fff',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#fecdd3' }}>{feat.properties.title}</div>
                  <div style={{ fontSize: 10, color: '#a7f3d0', marginTop: 1 }}>{feat.properties.source_title}</div>
                  {attrs.length > 0 && (
                    <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.78)', marginTop: 3 }}>
                      {attrs.map(([k, v]) => `${k}: ${String(v).slice(0, 40)}`).join(' · ')}
                    </div>
                  )}
                  {feat.properties.audio_url && (
                    <audio controls src={feat.properties.audio_url} style={{ width: '100%', height: 26, marginTop: 5 }} onClick={(e) => e.stopPropagation()} />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <canvas
        ref={canvasRef}
        onContextMenu={(e) => e.preventDefault()}
        style={{ position: 'relative', zIndex: 1, width: '100%', height: '100%', pointerEvents: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', touchAction: 'none' }}
      />

      {/* Górny pasek intencji + ΣA */}
      <div style={{ ...pillStyle, top: 12, zIndex: xrayPopoverOpen ? 51 : 50 }}>
        {(['all', 'dzialki', 'energia', 'natura'] as IntentCategory[]).map((cat) => (
          <button key={cat} onClick={() => {
            intentRef.current = cat;
            setIntent(cat);
            if (pluginHostRef.current) selectLensPlugin(pluginHostRef.current, cat);
          }} style={btnStyle(intent === cat)}>
            {cat === 'all' ? 'Wszystkie' : cat.charAt(0).toUpperCase() + cat.slice(1)}
          </button>
        ))}
        <div ref={xrayPopoverRef} style={{ position: 'relative', marginLeft: 4 }}>
          <button
            type="button"
            aria-expanded={xrayPopoverOpen}
            aria-controls="sprytolupa-xray-results"
            onPointerDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onClick={() => setXrayPopoverOpen((open) => !open)}
            style={{ pointerEvents: 'auto', border: 0, padding: '4px 2px', background: 'transparent', cursor: 'pointer', fontFamily: 'ui-monospace, monospace', fontSize: 11, fontWeight: 600, color: '#047857', whiteSpace: 'nowrap' }}
          >
            ΣA {(xrayResult?.baseCrossIndex ?? 0).toFixed(2)}
          </button>
        </div>
        {!xrayPopoverOpen && xrayResult && xrayResult.totalLayersHit > 0 && xrayResult.layers[0]?.source_name && (
          <span style={{ position: 'absolute', top: '100%', right: 12, maxWidth: '80%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 10, color: '#315f42', background: 'rgba(255,255,255,0.88)', padding: '2px 6px', borderRadius: 4 }}>
            {xrayResult.layers[0].source_name}{xrayResult.layers[0].data_vintage ? ` · ${xrayResult.layers[0].data_vintage}` : ''}
          </span>
        )}
      </div>
          {xrayPopoverOpen && (
            <section
              ref={xrayCardRef}
              id="sprytolupa-xray-results"
              aria-label="Wyniki Super Sumy"
              style={{ position: 'fixed', top: 56, left: '50%', transform: 'translateX(-50%)', zIndex: 52, pointerEvents: 'auto', width: 'min(300px, calc(100vw - 24px))', maxHeight: 'min(60vh, 400px)', overflowY: 'auto', boxSizing: 'border-box', padding: 14, borderRadius: 8, border: '1px solid rgba(185, 225, 203, 0.25)', background: 'rgba(9, 28, 22, 0.94)', color: '#f1f8f3', boxShadow: '0 12px 30px rgba(0, 0, 0, 0.3)', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)', fontFamily: 'system-ui, sans-serif', touchAction: 'pan-y' }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <strong style={{ fontSize: 14 }}>Super Suma Σ!</strong>
                <strong style={{ fontSize: 16, fontFamily: 'ui-monospace, monospace' }}>{(xrayResult?.baseCrossIndex ?? 0).toFixed(2)}</strong>
              </div>
              {xrayResult?.synergyMultiplier !== undefined && xrayResult.synergyMultiplier > 1 && (
                <div style={{ display: 'inline-block', marginTop: 8, padding: '3px 6px', borderRadius: 4, background: 'rgba(221, 193, 109, 0.18)', color: '#f2d794', fontSize: 11, fontWeight: 600 }}>
                  Synergia ×{xrayResult.synergyMultiplier.toFixed(2)}
                </div>
              )}
              {!xrayResult ? (
                <p style={{ margin: '12px 0 0', color: '#c4d5ca', fontSize: 12 }}>Oczekiwanie na dane PostGIS</p>
              ) : xrayResult.totalLayersHit === 0 ? (
                <p style={{ margin: '12px 0 0', color: '#c4d5ca', fontSize: 12 }}>Brak przecięć w promieniu skanowania</p>
              ) : (
                <ul style={{ listStyle: 'none', margin: '12px 0 0', padding: 0 }}>
                  {xrayResult.layers.map((layer, index) => (
                    <li key={layer.layer_slug ?? `${layer.source_name}-${index}`} style={{ padding: '9px 0', borderTop: '1px solid rgba(185, 225, 203, 0.16)', overflowWrap: 'anywhere' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                        <strong style={{ fontSize: 12 }}>{layer.source_name}{layer.data_vintage ? ` · ${layer.data_vintage}` : ''}</strong>
                        <span style={{ flexShrink: 0, color: '#d8e8dc', fontSize: 11 }}>{layer.feature_count} trafień</span>
                      </div>
                      {layer.category && <div style={{ marginTop: 3, color: '#a6c4b1', fontSize: 10 }}>{layer.category}</div>}
                      {layer.sample_names && layer.sample_names.length > 0 && (
                        <div style={{ marginTop: 5, color: '#d8e8dc', fontSize: 11, lineHeight: 1.4 }}>{layer.sample_names.slice(0, 3).join(' · ')}</div>
                      )}
                      {layer.caveat && <div style={{ marginTop: 5, color: '#b8c8bc', fontSize: 10, lineHeight: 1.4 }}>{layer.caveat}</div>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

      {/* Komunikat po kliknięciu punktu wewnątrz kropli */}
      {statusMsg && (
        <div style={{ ...pillStyle, top: 56, background: '#0f172a', color: '#fff', border: 'none' }}>
          {statusMsg}
        </div>
      )}

      {/* Dolny pasek sterowania */}
      <div style={{ ...pillStyle, bottom: 16, maxWidth: '96vw', justifyContent: 'center', flexWrap: 'wrap' }}>
        <button onClick={() => {
          if (lensPositionRef.current) setWalkthroughPoint({ ...lensPositionRef.current });
          else setStatusMsg('Poczekaj na pozycję Sprytolupy.');
        }} style={btnStyle(false)}>
          Spacer 3D
        </button>
        <button onClick={() => setEdgeMode((v) => !v)} style={btnStyle(edgeMode)}>
          Nad palcem: {edgeMode ? 'ON' : 'OFF'}
        </button>
        <button onClick={enableGyro} style={btnStyle(gyroState === 'on')}>
          Żyroskop: {gyroState === 'on' ? 'ON' : gyroState === 'blocked' ? 'Zablok.' : 'OFF'}
        </button>
        <button onClick={() => setSimLight((v) => !v)} style={btnStyle(simLight)}>
          Światło
        </button>
      </div>
      {walkthroughPoint && <SprytolupaWalkthrough point={walkthroughPoint} onClose={() => setWalkthroughPoint(null)} />}
    </div>
  );
}
