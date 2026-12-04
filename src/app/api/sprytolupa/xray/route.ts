import { MAURITANIA_USGS_SOURCES } from "../../../../../lib/sprytolupa/plugins/mauritaniaMinerals";

const catalogReady = (reason: string) => Response.json({
  mode: "catalog-ready",
  postgisConnected: false,
  reason,
  registeredSources: MAURITANIA_USGS_SOURCES
});

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { lng, lat, radiusM = 1500, activeLayers } = body ?? {};
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceKey) {
      return catalogReady(`missing-env: url=${Boolean(supabaseUrl)} key=${Boolean(serviceKey)}`);
    }

    const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/analyze_lens_intersection`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`
      },
      body: JSON.stringify({
        p_lng: lng,
        p_lat: lat,
        p_radius_m: radiusM,
        ...(activeLayers !== undefined ? { p_active_layers: activeLayers } : {})
      })
    });

    if (!rpcRes.ok) {
      const errText = await rpcRes.text();
      return catalogReady(`rpc-${rpcRes.status}: ${errText.slice(0, 200)}`);
    }

    const data = await rpcRes.json();
    return Response.json({ mode: "postgis-live", postgisConnected: true, data });
  } catch (err) {
    return Response.json({
      mode: "error",
      postgisConnected: false,
      message: err instanceof Error ? err.message : "Unknown error"
    }, { status: 400 });
  }
}
