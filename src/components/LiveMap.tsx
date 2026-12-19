import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { io } from 'socket.io-client';

type OrderStatus = 'confirmed' | 'preparing' | 'ready' | 'driving_to_restaurant' | 'driver_at_restaurant' | 'picked_up' | 'en_route' | 'arriving' | 'delivered';
type LatLng = [number, number];

interface LiveMapProps {
  status: OrderStatus;
  express: boolean;
  orderId?: string;
  restaurantCoords?: LatLng | null;
  customerCoords?: LatLng | null;
  restaurantAddress?: string;
  customerAddress?: string;
  driverCoords?: LatLng | null; // last known position from the server (polling fallback)
}

const VANCOUVER: LatLng = [49.2827, -123.1207];
const DRIVER_STATUSES: OrderStatus[] = ['driving_to_restaurant', 'driver_at_restaurant', 'picked_up', 'en_route', 'arriving'];

// A coordinate pair is usable only if it is a real point (orders without geocoding store 0,0).
const valid = (c?: LatLng | null): c is LatLng =>
  !!c && Number.isFinite(c[0]) && Number.isFinite(c[1]) && !(c[0] === 0 && c[1] === 0);

// Free address lookup (OpenStreetMap), used only when the order has no saved coordinates.
const geocodeCache = new Map<string, LatLng | null>();
async function geocode(address?: string): Promise<LatLng | null> {
  if (!address || address.trim().length < 5) return null;
  if (geocodeCache.has(address)) return geocodeCache.get(address)!;
  try {
    const q = /vancouver|bc|british columbia|canada/i.test(address) ? address : `${address}, Vancouver, BC`;
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ca&q=${encodeURIComponent(q)}`, {
      headers: { 'Accept-Language': 'en' },
    });
    const data = await res.json();
    const hit: LatLng | null = Array.isArray(data) && data[0] ? [parseFloat(data[0].lat), parseFloat(data[0].lon)] : null;
    geocodeCache.set(address, hit);
    return hit;
  } catch {
    return null;
  }
}

const icon = (bg: string, svg: string, size = 36, extra = '') => L.divIcon({
  className: 'custom-marker',
  html: `<div style="background:${bg};width:${size}px;height:${size}px;border-radius:50%;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 12px rgba(0,0,0,0.35);border:${size > 40 ? 3 : 2}px solid white;position:relative;">${svg}${extra}</div>`,
  iconSize: [size, size], iconAnchor: [size / 2, size / 2],
});
const RESTAURANT_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.4 2 1 2.8V20a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8.2c.6-.8 1-1.7 1-2.8V2"/><path d="M7 2v5"/><path d="M11 2v5"/><path d="M15 2v5"/></svg>';
const HOME_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>';
const DRIVER_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M15 6a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm-3 11.5V14l-3-3 4-3 2 2h3"/></svg>';

// Straight-line distance in km, for a rough "x km away".
function km(a: LatLng, b: LatLng) {
  const R = 6371, dLat = (b[0] - a[0]) * Math.PI / 180, dLng = (b[1] - a[1]) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export const LiveMap = ({ status, express, orderId, restaurantCoords, customerCoords, restaurantAddress, customerAddress, driverCoords: driverFromServer }: LiveMapProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const restaurantMarker = useRef<L.Marker | null>(null);
  const customerMarker = useRef<L.Marker | null>(null);
  const driverMarker = useRef<L.Marker | null>(null);
  const routeLine = useRef<L.Polyline | null>(null);
  const fitted = useRef(false);

  const [rest, setRest] = useState<LatLng | null>(valid(restaurantCoords) ? restaurantCoords : null);
  const [home, setHome] = useState<LatLng | null>(valid(customerCoords) ? customerCoords : null);
  const [liveDriver, setLiveDriver] = useState<LatLng | null>(null);

  // Saved coordinates win; otherwise look the addresses up once.
  useEffect(() => {
    if (valid(restaurantCoords)) { setRest(restaurantCoords); return; }
    let on = true; geocode(restaurantAddress).then(c => { if (on && c) setRest(c); });
    return () => { on = false; };
  }, [restaurantCoords?.[0], restaurantCoords?.[1], restaurantAddress]);
  useEffect(() => {
    if (valid(customerCoords)) { setHome(customerCoords); return; }
    let on = true; geocode(customerAddress).then(c => { if (on && c) setHome(c); });
    return () => { on = false; };
  }, [customerCoords?.[0], customerCoords?.[1], customerAddress]);

  // Live GPS from the driver's phone, pushed by the server to this order's room.
  useEffect(() => {
    if (!orderId) return;
    const socket = io('https://api.boufet.com', { transports: ['polling', 'websocket'] });
    socket.on('connect', () => socket.emit('join_order', orderId));
    socket.on('driver_location', (d: { order_id?: string; lat: number; lng: number }) => {
      if (d.order_id && d.order_id !== orderId) return;
      const c: LatLng = [Number(d.lat), Number(d.lng)];
      if (valid(c)) setLiveDriver(c);
    });
    return () => { socket.disconnect(); };
  }, [orderId]);

  const driver = liveDriver || (valid(driverFromServer) ? driverFromServer : null);
  const showDriver = DRIVER_STATUSES.includes(status) && !!driver;

  // Create the map once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, { zoomControl: false, attributionControl: true }).setView(VANCOUVER, 12);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    // OpenStreetMap tiles need no API key (CARTO now requires one).
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; };
  }, []);

  // Place or move the pins, and frame them.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const place = (ref: React.MutableRefObject<L.Marker | null>, pos: LatLng | null, ic: L.DivIcon, label: string) => {
      if (!pos) { ref.current?.remove(); ref.current = null; return; }
      if (ref.current) ref.current.setLatLng(pos);
      else ref.current = L.marker(pos, { icon: ic }).addTo(map).bindPopup(label);
    };
    place(restaurantMarker, rest, icon('#f97316', RESTAURANT_SVG), `<b>Restaurant</b>${restaurantAddress ? `<br>${restaurantAddress}` : ''}`);
    place(customerMarker, home, icon('#3b82f6', HOME_SVG), `<b>Your address</b>${customerAddress ? `<br>${customerAddress}` : ''}`);
    place(driverMarker, showDriver ? driver : null,
      icon('#16a34a', DRIVER_SVG, 44, express ? '<span style="position:absolute;top:-6px;right:-6px;background:#eab308;color:white;font-size:10px;font-weight:bold;padding:2px 6px;border-radius:999px;border:2px solid white;">EXP</span>' : ''),
      '<b>Your driver</b>');

    routeLine.current?.remove(); routeLine.current = null;
    if (rest && home) routeLine.current = L.polyline([rest, home], { color: '#f97316', weight: 4, opacity: 0.5, dashArray: '8, 10' }).addTo(map);

    const pts = [rest, home, showDriver ? driver : null].filter(Boolean) as LatLng[];
    if (pts.length === 0) return;
    if (!fitted.current || pts.length > 1) {
      if (pts.length === 1) map.setView(pts[0], 15);
      else map.fitBounds(L.latLngBounds(pts), { padding: [50, 50], maxZoom: 16 });
      if (pts.length > 1) fitted.current = true;
    }
  }, [rest, home, driver?.[0], driver?.[1], showDriver, express, restaurantAddress, customerAddress]);

  const target = status === 'driving_to_restaurant' || status === 'driver_at_restaurant' ? rest : home;
  const distance = showDriver && driver && target ? km(driver, target) : null;
  const headline = status === 'delivered' ? 'Delivered'
    : status === 'arriving' ? 'Driver has arrived'
    : distance !== null ? `${distance < 1 ? `${Math.round(distance * 1000)} m` : `${distance.toFixed(1)} km`} away`
    : DRIVER_STATUSES.includes(status) ? 'Waiting for driver GPS'
    : status === 'ready' ? 'Finding a driver' : 'Preparing your order';

  return (
    <div className="relative w-full h-80 sm:h-96 rounded-2xl overflow-hidden border border-border">
      <div ref={containerRef} className="w-full h-full" />
      <div className="absolute top-3 left-3 bg-background/90 backdrop-blur-sm rounded-xl px-3 py-2 border border-border shadow-lg z-[400]">
        <div className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${showDriver && liveDriver ? 'bg-green-500 animate-pulse' : 'bg-yellow-500'}`} />
          <span className="text-sm font-bold">{showDriver && liveDriver ? 'Live GPS · ' : ''}{headline}</span>
        </div>
      </div>
      {express && (
        <div className="absolute top-3 right-3 bg-yellow-500/90 rounded-xl px-3 py-2 shadow-lg z-[400]">
          <span className="text-sm font-bold text-white">Express</span>
        </div>
      )}
      {!rest && !home && (
        <div className="absolute inset-x-3 bottom-3 bg-background/90 rounded-xl px-3 py-2 border border-border z-[400] text-xs text-muted-foreground">
          Loading the restaurant and your address on the map…
        </div>
      )}
    </div>
  );
};
