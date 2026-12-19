import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { io } from 'socket.io-client';
import {
  Phone, CheckCircle, DollarSign, Clock, Star, Package, Power, Camera,
  Menu, Home, Calendar, User, Settings, ChevronRight, Shield, Moon, Sun,
  Bell, HelpCircle, LogOut, Award, BarChart2, Truck
} from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, BarChart, Bar } from 'recharts';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ShiftTimer } from '../components/ShiftTimer';
import PickupTimer from '../components/PickupTimer';
import EarningsDetail from '../components/EarningsDetail';
import { useAuth } from '../lib/auth';
import { DriverAccount, type DriverProfile, type DriverPrefs } from '../components/driver/DriverAccount';
import { DriverAccountStatus } from '../components/DriverAccountStatus';

const API: string = (import.meta as any).env.VITE_API_URL || 'https://api.boufet.com';
const sf = (n:any) => { const v=Number(n); return isNaN(v)?"0.00":v.toFixed(2); };

interface DeliveryJob {
  id: string; order_id?: string; restaurant: string; restaurantAddress: string;
  customer: string; customerAddress: string; distance: string;
  earnings: number; accepted_at?: string; tip: number; items: string[];
  status: "available"|"accepted"|"arrived-restaurant"|"picked-up"|"arrived-customer"|"delivered"|"cancelled";
  timeLeft: string; orderTime: string; instructions?: string; phone?: string;
}

const initialJobs: DeliveryJob[] = [];

const ZoneMap = ({ isOnline, darkMode }: { isOnline: boolean; darkMode: boolean }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, { zoomControl: false, attributionControl: true })
      .setView([49.2650, -123.1800], 12);
    // OpenStreetMap tiles need no API key (CARTO now does). Dark mode darkens the same tiles with a filter.
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      className: darkMode ? "boufet-dark-tiles" : "",
    }).addTo(map);

    const zone: [number, number][] = [
      [49.2827, -123.1207], [49.2827, -123.0800], [49.2600, -123.0800],
      [49.2400, -123.1000], [49.2350, -123.1400], [49.2500, -123.2200],
      [49.2600, -123.2500], [49.2750, -123.2500], [49.2900, -123.2000],
      [49.2950, -123.1600], [49.2900, -123.1400], [49.2827, -123.1207],
    ];
    L.polygon(zone, { color: "#0d9488", weight: 3, fillColor: "#0d9488", fillOpacity: isOnline ? 0.18 : 0.08 }).addTo(map);

    L.marker([49.265, -123.19], {
      icon: L.divIcon({ className: "", html: `<div style="background:rgba(13,148,136,0.9);color:white;font-weight:bold;font-size:12px;padding:4px 10px;border-radius:20px;white-space:nowrap;">BC: Vancouver West</div>`, iconAnchor: [70, 10] })
    }).addTo(map);

    [[49.2827, -123.1207, "Downtown"], [49.2700, -123.1550, "Kitsilano"], [49.2680, -123.2460, "UBC"]].forEach(([lat, lng, name]: any) => {
      L.marker([lat, lng], { icon: L.divIcon({ className: "", html: `<div style="background:#f97316;width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:18px;box-shadow:0 4px 12px rgba(249,115,22,0.6);border:2px solid white;">🔥</div>`, iconSize: [36, 36], iconAnchor: [18, 18] }) }).addTo(map).bindPopup(`<b>${name}</b><br>Busy hotspot`);
    });

    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; };
  }, []);

  return <div ref={containerRef} className="w-full h-full" />;
};

// Driver calls are signed with the driver's own login, not a shared secret.
const driverHeaders = () => ({
  "Content-Type": "application/json",
  Authorization: `Bearer ${localStorage.getItem("boufet_token") || ""}`,
});

// Short two-tone chime for a new offer (no audio file needed).
const chime = () => {
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    const ctx = new Ctx();
    [880, 1320].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      const t = ctx.currentTime + i * 0.18;
      g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      o.start(t); o.stop(t + 0.17);
    });
  } catch { /* sound not available */ }
};

export const DriverApp = () => {
  const { user, logout, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const token = (typeof window !== "undefined" && localStorage.getItem("boufet_token")) || "";
  // Drivers must be signed in; send them to the login page and back here afterwards.
  useEffect(() => {
    if (!authLoading && !user) navigate("/login?next=/driver", { replace: true });
  }, [authLoading, user, navigate]);
  const rawAccountStatus = (user as any)?.account_status?.trim().toLowerCase();
  const deactivated = (user as any)?.is_active === false || (rawAccountStatus !== undefined && rawAccountStatus !== "active" && rawAccountStatus !== "activated");
  const driverId = user?.id || localStorage.getItem("driver_id") || "drv_anon";
  const [darkMode, setDarkModeState] = useState(() => { try { return localStorage.getItem("boufet_driver_dark") !== "0"; } catch { return true; } });
  const setDarkMode = (v: boolean) => { setDarkModeState(v); try { localStorage.setItem("boufet_driver_dark", v ? "1" : "0"); } catch { /* storage off */ } };
  const [isOnline, setIsOnline] = useState(false);
  const [activeScreen, setActiveScreen] = useState<"home"|"schedule"|"account"|"earnings"|"ratings">("home");
  const [menuOpen, setMenuOpen] = useState(false);
  const [jobs, setJobs] = useState<DeliveryJob[]>(initialJobs);
  const [activeJob, setActiveJob] = useState<DeliveryJob | null>(null);

  // Resume active job from backend on mount/refresh
  useEffect(() => {
    if (!driverId || driverId === "drv_anon") return;
    fetch(`${API}/api/orders?status=driver_assigned,picked_up,out_for_delivery&driver_id=${driverId}&limit=1`)
      .then(r => r.json())
      .then(data => {
        if (Array.isArray(data) && data.length > 0) {
          const o = data[0];
          const statusMap: Record<string, DeliveryJob["status"]> = {
            driver_assigned: "accepted",
            picked_up: "picked-up",
            out_for_delivery: "arrived-customer",
          };
          setActiveJob({
            id: o.id,
            order_id: o.id,
            restaurant: o.restaurant_name || "Restaurant",
            restaurantAddress: o.restaurant_address || "",
            customer: o.customer_name || "Customer",
            customerAddress: o.customer_address || "",
            distance: "",
            earnings: parseFloat(o.driver_total) || 0,
            accepted_at: o.accepted_at,
            tip: parseFloat(o.tip) || 0,
            items: (o.items || []).map((i: any) => `${i.quantity}x ${i.name}`),
            status: statusMap[o.status] || "accepted",
            timeLeft: "20:00",
            orderTime: o.created_at,
          });
        }
      })
      .catch(() => {});
  }, [driverId]);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const waitIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const [showPhotoModal, setShowPhotoModal] = useState(false);
  const [showEarningsDetail, setShowEarningsDetail] = useState<string | null>(null);
  // Real numbers only: everything below comes from the server (zero until the first delivery).
  const [earnings, setEarnings] = useState({ today: 0, week: 0, trips: 0, lifetime: 0 });
  const [weekBreakdown, setWeekBreakdown] = useState({ base: 0, tips: 0, extras: 0, total: 0 });
  const [weeklyEarnings, setWeeklyEarnings] = useState<{ day: string; earnings: number }[]>([]);
  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [tier, setTier] = useState<{ tier: string; deliveries_90d: number; next_tier: string | null; deliveries_for_next: number } | null>(null);
  const [preferences, setPreferencesState] = useState<DriverPrefs>(() => {
    try { return { vapeDelivery: false, cashOnDelivery: false, sound: true, ...JSON.parse(localStorage.getItem("boufet_driver_prefs") || "{}") }; } catch { return { vapeDelivery: false, cashOnDelivery: false, sound: true }; }
  });
  const setPreferences = (p: DriverPrefs) => { setPreferencesState(p); try { localStorage.setItem("boufet_driver_prefs", JSON.stringify(p)); } catch { /* storage off */ } };

  const soundRef = useRef(preferences.sound);
  useEffect(() => { soundRef.current = preferences.sound; }, [preferences.sound]);

  const loadAccount = useCallback(() => {
    if (!token) return;
    const h = { Authorization: `Bearer ${token}` };
    fetch(`${API}/api/drivers/earnings`, { headers: h }).then(r => (r.ok ? r.json() : null)).then(d => {
      if (!d) return;
      setEarnings({ today: Number(d.today?.earnings || 0), week: Number(d.week?.earnings || 0), trips: Number(d.today?.trips || 0), lifetime: Number(d.lifetime?.earnings || 0) });
      const w = d.week || {};
      setWeekBreakdown({ base: Number(w.base || 0), tips: Number(w.tips || 0), extras: Number(w.distance || 0) + Number(w.legal_top_up || 0) + Number(w.policy_top_up || 0), total: Number(w.earnings || 0) });
      const byDay = new Map((d.daily || []).map((x: any) => [x.day, Number(x.earnings || 0)]));
      const days: { day: string; earnings: number }[] = [];
      for (let i = 6; i >= 0; i--) {
        const dt = new Date(Date.now() - i * 86400000);
        const key = dt.toLocaleDateString("en-CA", { timeZone: "America/Vancouver" });
        days.push({ day: dt.toLocaleDateString("en-CA", { weekday: "short", timeZone: "America/Vancouver" }), earnings: (byDay.get(key) as number) || 0 });
      }
      setWeeklyEarnings(days);
    }).catch(() => {});
    fetch(`${API}/api/drivers/me/profile`, { headers: h }).then(r => (r.ok ? r.json() : null)).then(d => { if (d) setProfile(d); }).catch(() => {});
    fetch(`${API}/api/drivers/me/tier`, { headers: h }).then(r => (r.ok ? r.json() : null)).then(d => { if (d?.tier) setTier(d); }).catch(() => {});
  }, [token]);
  useEffect(() => { loadAccount(); }, [loadAccount]);

  // SINGLE socket — GPS + job listener merged
  useEffect(() => {
    if (!isOnline) return;
    const socket = io(API, { transports: ["polling", "websocket"] });
    console.log("Driver going online, connecting socket...");

    socket.on("connect", () => {
      console.log("Driver socket connected:", socket.id);
      socket.emit("driver_online", {
        driver_id: driverId,
        vehicle_type: "car"
      });
      // Fetch existing ready orders
      fetch(`${API}/api/orders?status=ready,driver_assigned&limit=20`)
        .then(r => r.json())
        .then((orders: any[]) => {
          if (!Array.isArray(orders)) return;
          const existingJobs: DeliveryJob[] = orders.map((o: any) => ({
            id: o.id,
            order_id: o.id,
            restaurant: o.restaurant_name || "Restaurant",
            restaurantAddress: o.restaurant_address || "Vancouver, BC",
            customer: o.customer_name || "Customer",
            customerAddress: o.customer_address || "",
            distance: "",
            earnings: Number(o.driver_total || 0),
            tip: Number(o.tip || 0),
            items: ["Order ready for pickup"],
            status: "available" as const,
            timeLeft: "30 min",
            orderTime: new Date(o.created_at || Date.now()).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"}),
          }));
          console.log("Loaded", existingJobs.length, "ready orders from DB");
          setJobs(prev => {
            const ids = new Set(prev.map(j => j.id));
            return [...prev, ...existingJobs.filter(j => !ids.has(j.id))];
          });
        })
        .catch(err => console.log("Fetch error:", err));
    });

    socket.on("connect_error", (e) => console.log("Driver socket error:", e.message));

    // GPS
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        socket.emit("driver_location", { lat: pos.coords.latitude, lng: pos.coords.longitude });
      },
      (err) => console.warn("GPS:", err),
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 }
    );

    // Job listeners
    socket.on("new_job", (data: any) => {
      console.log("NEW JOB RECEIVED:", data);
      const job: DeliveryJob = {
        id: data.order_id || data.id || String(Date.now()),
        order_id: data.order_id || data.id,
        restaurant: data.restaurant_name || "Restaurant",
        restaurantAddress: data.restaurant_address || "Vancouver, BC",
        customer: data.customer_name || "Customer",
        customerAddress: data.customer_address || "",
        distance: data.distance || "",
        earnings: parseFloat(data.driver_pay || data.earnings || 0),
        tip: parseFloat(data.tip || 0),
        items: data.items || ["Order ready"],
        status: "available" as const,
        timeLeft: "30 min",
        orderTime: new Date().toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"}),
      };
      setJobs(prev => [...prev.filter(j => j.id !== job.id), job]);
      if (soundRef.current) chime();
    });
    socket.on("job_reassigned", (data: any) => {
      const job: DeliveryJob = {
        id: data.order_id || data.id || String(Date.now()),
        order_id: data.order_id || data.id,
        restaurant: data.restaurant_name || "Restaurant",
        restaurantAddress: data.restaurant_address || "Vancouver, BC",
        customer: data.customer_name || "Customer",
        customerAddress: data.customer_address || "",
        distance: "",
        earnings: parseFloat(data.driver_pay || 0),
        tip: parseFloat(data.tip || 0),
        items: ["Order ready"],
        status: "available" as const,
        timeLeft: "30 min",
        orderTime: new Date().toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"}),
      };
      setJobs(prev => [...prev.filter(j => j.id !== job.id), job]);
    });
    socket.on("job_taken", (jobId: string) => {
      setJobs(prev => prev.filter(j => j.id !== jobId));
    });

    return () => {
      navigator.geolocation.clearWatch(watchId);
      socket.disconnect();
    };
  }, [isOnline]);

  const acceptJob = async (id: string) => {
    const job = jobs.find(j => j.id === id);
    if (!job) return;
    try {
      const res = await fetch(`${API}/api/orders/${id}/driver-accept`, {
        method: "POST",
        headers: driverHeaders(),
        body: JSON.stringify({
          driver_id: driverId,
          driver_name: localStorage.getItem("driver_name") || "Boufet Driver",
          accepted_at: new Date().toISOString()
        })
      });
      if (!res.ok) throw new Error("Failed to accept job");
      setActiveJob({ ...job, status: "accepted" });
      setJobs(jobs.map(j => j.id === id ? { ...j, status: "accepted" as const } : j));
      // Start wait timer
      setWaitSeconds(0);
      if (waitIntervalRef.current) clearInterval(waitIntervalRef.current);
      waitIntervalRef.current = setInterval(() => {
        setWaitSeconds(s => s + 1);
      }, 1000);
    } catch (err) {
      alert("Could not accept job — another driver may have taken it.");
      setJobs(prev => prev.filter(j => j.id !== id));
    }
  };
  const declineJob = async (id: string) => {
    try {
      await fetch(`${API}/api/orders/${id}/driver-decline`, {
        method: "POST",
        headers: driverHeaders(),
        body: JSON.stringify({
          driver_id: driverId,
          declined_at: new Date().toISOString()
        })
      });
    } catch (e) {}
    setJobs(jobs.filter(j => j.id !== id));
  };
  const updateJobStatus = async (status: DeliveryJob["status"]) => {
    if (!activeJob) return;
    const updated = { ...activeJob, status };
    setActiveJob(updated); setJobs(jobs.map(j => j.id === activeJob.id ? updated : j));

    if (status === "arrived-restaurant") {
      await fetch(`${API}/api/orders/${activeJob.id}/driver-arrived-restaurant`, {
        method: "POST",
        headers: driverHeaders(),
        body: JSON.stringify({ status: "driver_at_restaurant", arrived_at: new Date().toISOString() })
      });
    }

    if (status === "picked-up") {
      // Stop wait timer, calculate wait fee
      if (waitIntervalRef.current) clearInterval(waitIntervalRef.current);
      const waitMinutes = Math.ceil(waitSeconds / 60);
      const waitFee = waitMinutes > 5 ? (waitMinutes - 5) * 0.50 : 0;
      await fetch(`${API}/api/orders/${activeJob.id}/status`, {
        method: "POST",
        headers: driverHeaders(),
        body: JSON.stringify({
          status: "out_for_delivery",
          picked_up_at: new Date().toISOString(),
          wait_minutes: waitMinutes,
          wait_fee: waitFee
        })
      });
    }

    if (status === "arrived-customer") {
      await fetch(`${API}/api/orders/${activeJob.id}/status`, {
        method: "POST",
        headers: driverHeaders(),
        body: JSON.stringify({ status: "arrived" })
      });
    }

    if (status === "delivered") {
      await fetch(`${API}/api/orders/${activeJob.id}/status`, {
        method: "POST",
        headers: driverHeaders(),
        body: JSON.stringify({
          status: "delivered",
          delivered_at: new Date().toISOString()
        })
      });
      loadAccount();
      setActiveJob(null);
    }
  };

  const availableJobs = jobs.filter(j => j.status === "available");
  const bg = darkMode ? "bg-gray-950 text-white" : "bg-gray-50 text-gray-900";
  const cardBg = darkMode ? "bg-gray-900 border-gray-800" : "bg-white border-gray-200";
  const muted = darkMode ? "text-gray-400" : "text-gray-500";

  const NavBtn = ({ icon: Icon, label, screen }: any) => (
    <button onClick={() => setActiveScreen(screen)} className={`flex-1 flex flex-col items-center py-3 gap-1 ${activeScreen === screen ? "text-teal-400" : muted}`}>
      <Icon className="w-5 h-5" /><span className="text-xs">{label}</span>
    </button>
  );

  const Toggle = ({ value, onChange }: { value: boolean; onChange: () => void }) => (
    <button onClick={onChange} className={`w-12 h-7 rounded-full transition-colors flex-shrink-0 ${value ? "bg-teal-600" : darkMode ? "bg-gray-700" : "bg-gray-300"} relative`}>
      <div className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-transform ${value ? "translate-x-6" : "translate-x-1"}`} />
    </button>
  );

  return (
    <div className={`min-h-screen ${bg} flex flex-col relative overflow-hidden`}>

      {/* Slide-out menu */}
      <AnimatePresence>
        {menuOpen && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/60 z-40" onClick={() => setMenuOpen(false)} />
            <motion.div initial={{ x: -300 }} animate={{ x: 0 }} exit={{ x: -300 }} transition={{ type: "spring", damping: 25 }}
              className={`fixed left-0 top-0 bottom-0 w-72 z-50 ${darkMode ? "bg-gray-900" : "bg-white"} shadow-2xl flex flex-col`}>
              <div className="p-6 pt-12 bg-gradient-to-br from-teal-700 to-teal-500">
                <div className="w-16 h-16 rounded-full bg-white/20 flex items-center justify-center text-white font-bold text-2xl mb-3">{`${(profile?.first_name || (user as any)?.first_name || "D").charAt(0)}${(profile?.last_name || "").charAt(0)}`.toUpperCase()}</div>
                <h2 className="text-white font-bold text-xl">{[profile?.first_name || (user as any)?.first_name, profile?.last_name ? `${profile.last_name[0]}.` : ""].filter(Boolean).join(" ") || "Boufet Driver"}</h2>
                <div className="flex items-center gap-2 mt-1"><Award className="w-4 h-4 text-yellow-300" /><span className="text-teal-100 text-sm">{tier ? `${tier.tier.charAt(0).toUpperCase()}${tier.tier.slice(1)} Driver` : "Driver"}</span></div>
              </div>
              <div className="flex-1 py-4">
                {([["home","Home",Home],["schedule","Schedule",Calendar],["account","Account",User],["ratings","Ratings",Star],["earnings","Earnings",DollarSign]] as any[]).map(([screen,label,Icon]) => (
                  <button key={screen} onClick={() => { setActiveScreen(screen); setMenuOpen(false); }}
                    className={`w-full flex items-center gap-4 px-6 py-4 ${activeScreen === screen ? "bg-teal-600/20 text-teal-400" : darkMode ? "text-gray-300 hover:bg-gray-800" : "text-gray-700 hover:bg-gray-100"}`}>
                    <Icon className="w-5 h-5" /><span className="font-medium">{label}</span>
                    {activeScreen === screen && <ChevronRight className="w-4 h-4 ml-auto" />}
                  </button>
                ))}
              </div>
              <div className={`p-4 border-t ${darkMode ? "border-gray-800" : "border-gray-200"}`}>
                <button onClick={() => setDarkMode(!darkMode)} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl mb-2 ${darkMode ? "bg-gray-800 text-gray-300" : "bg-gray-100 text-gray-700"}`}>
                  {darkMode ? <Sun className="w-5 h-5 text-yellow-400" /> : <Moon className="w-5 h-5" />}
                  <span className="font-medium">{darkMode ? "Light Mode" : "Dark Mode"}</span>
                  <Toggle value={darkMode} onChange={() => setDarkMode(!darkMode)} />
                </button>
                <button onClick={logout} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-red-400`}><LogOut className="w-5 h-5" /><span>Log out</span></button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Top bar */}
      <div className={`flex items-center justify-between px-4 py-3 ${cardBg} border-b z-30`}>
        <button onClick={() => setMenuOpen(true)} className={`p-2 rounded-full ${darkMode ? "bg-gray-800" : "bg-gray-100"}`}><Menu className="w-5 h-5" /></button>
        <div className="text-center"><p className={`text-xs ${muted}`}>This week</p><p className="font-bold text-lg text-teal-400">${sf(earnings.week)}</p></div>
        <div className="flex gap-2">
          <button aria-label="Notifications" onClick={() => setActiveScreen("account")} className={`p-2 rounded-full ${darkMode ? "bg-gray-800" : "bg-gray-100"} relative`}><Bell className="w-5 h-5" />{(!profile?.vehicle || !profile?.phone) && <span className="absolute top-1 right-1 w-2 h-2 bg-red-500 rounded-full" />}</button>
          <a href="mailto:support@boufet.com?subject=Driver%20help" aria-label="Help" className={`p-2 rounded-full ${darkMode ? "bg-gray-800" : "bg-gray-100"}`}><HelpCircle className="w-5 h-5" /></a>
        </div>
      </div>

      {/* HOME */}
      {activeScreen === "home" && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="relative" style={{ height: "55vh" }}>
            <ZoneMap isOnline={isOnline} darkMode={darkMode} />
            <div className="absolute top-3 left-0 right-0 flex justify-center z-[400]">
              <div className={`flex items-center gap-2 px-4 py-2 rounded-full shadow-lg ${isOnline ? "bg-teal-600" : darkMode ? "bg-gray-800" : "bg-white"}`}>
                <div className={`w-2 h-2 rounded-full ${isOnline ? "bg-white animate-pulse" : "bg-gray-400"}`} />
                <span className={`text-sm font-bold ${isOnline ? "text-white" : muted}`}>{isOnline ? "Looking for offers" : "You're offline"}</span>
              </div>
            </div>
            <div className="absolute bottom-3 left-3 z-[400]">
              <div className={`flex items-center gap-2 px-3 py-2 rounded-full ${darkMode ? "bg-gray-900/90" : "bg-white/90"} backdrop-blur-sm`}>
                <Clock className="w-4 h-4 text-teal-400" /><span className="text-sm font-bold">est. 2–10 min</span>
              </div>
            </div>
          </div>
          <div className={`flex-1 ${darkMode ? "bg-gray-900" : "bg-white"} rounded-t-3xl -mt-4 z-10 shadow-2xl px-4 pt-5 pb-4 overflow-y-auto`}>
            {deactivated && (
              <div className="mb-4"><DriverAccountStatus status="deactivated" driverId={user?.id} reason={(user as any)?.deactivation_reason} effectiveAt={(user as any)?.deactivated_at} appealStatus={(user as any)?.appeal_status} /></div>
            )}
            {!deactivated && profile && (!profile.vehicle || !profile.phone) && (
              <button onClick={() => setActiveScreen("account")} className="w-full text-left mb-4 rounded-2xl border border-amber-500/50 bg-amber-500/10 p-4 text-sm"><span className="font-bold">Finish your profile:</span> add your {!profile.phone ? "phone number" : ""}{!profile.phone && !profile.vehicle ? " and " : ""}{!profile.vehicle ? "vehicle" : ""} so restaurants and customers can find you.</button>
            )}
            <button disabled={deactivated} onClick={() => setIsOnline(!isOnline)}
              className={`w-full py-4 rounded-2xl font-bold text-lg mb-4 ${isOnline ? "bg-gray-700 text-white" : "bg-teal-600 text-white shadow-lg shadow-teal-500/30"}`}>
              {isOnline ? "Go Offline" : "Go Online"}
            </button>
              <ShiftTimer token={token} province="BC" />           
 <div className="grid grid-cols-3 gap-3 mb-4">
              {[["Today", `$${sf(earnings.today)}`, "text-teal-400"], ["Trips", `${earnings.trips}`, ""], ["Rating", profile?.stats.customer_rating != null ? `${profile.stats.customer_rating}★` : "New", "text-yellow-400"]].map(([label, val, color]) => (
                <div key={label} className={`${darkMode ? "bg-gray-800" : "bg-gray-50"} rounded-2xl p-3 text-center`}>
                  <p className={`text-xs ${muted} mb-1`}>{label}</p><p className={`font-bold ${color}`}>{val}</p>
                </div>
              ))}
            </div>
            {activeJob && (
              <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
                className={`${darkMode ? "bg-gray-800 border-teal-500" : "bg-teal-50 border-teal-400"} border-2 rounded-2xl p-4 mb-4`}>
                <div className="flex justify-between mb-2"><span className="text-teal-400 font-bold text-sm">Active Delivery</span><span className={`text-xs ${muted}`}>{activeJob.id}</span></div>
                <div className="flex items-start gap-3 mb-3">
                  <div className="flex flex-col items-center"><div className="w-3 h-3 rounded-full bg-teal-500" /><div className="w-0.5 h-8 bg-gray-600 my-1" /><div className="w-3 h-3 rounded-full bg-orange-500" /></div>
                  <div className="flex-1">
                    <p className="font-bold text-sm">{activeJob.restaurant}</p><p className={`text-xs ${muted} mb-2`}>{activeJob.restaurantAddress}</p>
                    {activeJob.status === "accepted" && (
                      <PickupTimer
                        acceptedAt={activeJob.accepted_at || new Date().toISOString()}
                        restaurantAddress={activeJob.restaurantAddress || activeJob.restaurant}
                        estimatedDriveMinutes={Number(activeJob.distance) || 12}
                      />
                    )}
                    <p className="font-bold text-sm">{activeJob.customer}</p><p className={`text-xs ${muted}`}>{activeJob.customerAddress}</p>
                  </div>
                  <div className="text-right"><p className="font-bold text-teal-400">${sf((Number(activeJob.earnings || 0)))}</p><p className={`text-xs ${muted}`}>{activeJob.distance}</p></div>
                </div>
                <div className="mb-3">
                  {activeJob.status === "accepted" && (
                    <div className="p-2 bg-yellow-900/30 border border-yellow-600 rounded-lg mb-2">
                      <p className="text-yellow-400 text-sm font-bold">
                        Wait time: {Math.floor(waitSeconds / 60)}m {waitSeconds % 60}s
                      </p>
                      {waitSeconds > 300 && (
                        <p className="text-green-400 text-xs">
                          +${sf(((Math.ceil(waitSeconds / 60) - 5) * 0.50))} wait fee earning
                        </p>
                      )}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {activeJob.status === "accepted" && <><button onClick={() => updateJobStatus("arrived-restaurant")} className="py-3 rounded-xl bg-teal-600 text-white font-bold text-sm">Arrived at Restaurant</button><a href={`tel:${activeJob.phone}`} className="py-3 rounded-xl bg-gray-700 text-white font-bold text-sm flex items-center justify-center gap-1"><Phone className="w-4 h-4" />Call</a></>}
                  {activeJob.status === "arrived-restaurant" && <button onClick={() => updateJobStatus("picked-up")} className="col-span-2 py-3 rounded-xl bg-teal-600 text-white font-bold">Confirm Pickup</button>}
                  {activeJob.status === "picked-up" && <><button onClick={() => updateJobStatus("arrived-customer")} className="py-3 rounded-xl bg-teal-600 text-white font-bold text-sm">Arrived at Customer</button><a href={`tel:${activeJob.phone}`} className="py-3 rounded-xl bg-gray-700 text-white font-bold text-sm flex items-center justify-center gap-1"><Phone className="w-4 h-4" />Call</a></>}
                  {activeJob.status === "arrived-customer" && <button onClick={() => setShowPhotoModal(true)} className="col-span-2 py-3 rounded-xl bg-teal-600 text-white font-bold flex items-center justify-center gap-2"><Camera className="w-4 h-4" />Complete Delivery</button>}
                </div>
              </motion.div>
            )}
            {isOnline && !activeJob && availableJobs.map(job => (
              <motion.div key={job.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                className={`${darkMode ? "bg-gray-800 border-gray-700" : "bg-gray-50 border-gray-200"} border rounded-2xl p-4 mb-3`}>
                <div className="flex justify-between mb-2">
                  <div><p className="font-bold">{job.restaurant}</p><p className={`text-xs ${muted}`}>{job.distance} · {job.timeLeft} to accept</p></div>
                  <div className="text-right"><p className="font-bold text-teal-400 text-lg">${sf((Number(job.earnings || 0) + Number(job.tip || 0)))}</p><p className={`text-xs ${muted}`}>${sf(Number(job.earnings || 0))} + ${sf(Number(job.tip || 0))} tip</p></div>
                </div>
                <p className={`text-xs ${muted} mb-3`}>{job.customer} · {job.customerAddress}</p>
                <div className="flex gap-2">
                  <button onClick={() => acceptJob(job.id)} className="flex-1 py-3 rounded-xl bg-teal-600 text-white font-bold">Accept</button>
                  <button onClick={() => declineJob(job.id)} className={`flex-1 py-3 rounded-xl ${darkMode ? "bg-gray-700 text-gray-300" : "bg-gray-200 text-gray-600"} font-bold`}>Decline</button>
                </div>
              </motion.div>
            ))}
            {!isOnline && <div className={`text-center py-8 ${muted}`}><Power className="w-12 h-12 mx-auto mb-3 opacity-30" /><p>Go online to receive orders</p></div>}
          </div>
        </div>
      )}

      {/* SCHEDULE */}
      {activeScreen === "schedule" && (
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <h1 className="text-2xl font-bold mb-2">Schedule</h1>
          <p className={`text-sm ${muted} mb-5`}>Reserved shifts are coming soon. For now, drive when you like: go online any time inside your zone.</p>
          <div className={`${cardBg} border rounded-2xl p-5`}>
            <p className={`text-xs ${muted} mb-1`}>Your zone</p>
            <p className="font-bold text-lg mb-3">BC: Vancouver West</p>
            <p className={`text-sm ${muted} mb-4`}>Busiest times are usually lunch (11:30–1:30) and dinner (5–9). The orange spots on the map show where orders come from most.</p>
            <button onClick={() => setActiveScreen("home")} className="px-4 py-3 rounded-xl bg-teal-600 text-white font-bold text-sm">Go to the map</button>
          </div>
        </div>
      )}

      {/* EARNINGS */}
      {activeScreen === "earnings" && (
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <h1 className="text-2xl font-bold mb-4">Earnings</h1>
          <div className={`${cardBg} border rounded-2xl p-5 mb-4 cursor-pointer`} onClick={() => setShowEarningsDetail("today")}>
            <p className={`text-xs ${muted}`}>Today</p><p className="text-3xl font-bold text-teal-400">${sf(earnings.today)}</p>
            <p className={`text-sm ${muted}`}>{earnings.trips} {earnings.trips === 1 ? "delivery" : "deliveries"} · tap for each order</p>
          </div>
          <div className={`${cardBg} border rounded-2xl p-5 mb-4`}>
            <p className={`text-xs ${muted} mb-3`}>Last 7 days — ${sf(earnings.week)}</p>
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={weeklyEarnings}>
                <CartesianGrid strokeDasharray="3 3" stroke={darkMode?"#374151":"#e5e7eb"} />
                <XAxis dataKey="day" stroke={darkMode?"#6b7280":"#9ca3af"} fontSize={11} /><YAxis stroke={darkMode?"#6b7280":"#9ca3af"} fontSize={11} />
                <Tooltip contentStyle={{ background: darkMode?"#111827":"#fff", border:"1px solid #374151", borderRadius:12 }} />
                <Bar dataKey="earnings" fill="#0d9488" radius={[6,6,0,0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {[["Base + bonuses",`$${sf(weekBreakdown.base)}`,""],["Tips (100% yours)",`$${sf(weekBreakdown.tips)}`,"text-teal-400"],["Distance + top-ups",`$${sf(weekBreakdown.extras)}`,"text-orange-400"],["Total (7 days)",`$${sf(weekBreakdown.total)}`,"text-teal-400"]].map(([l,v,c])=>(
              <div key={l} className={`${cardBg} border rounded-2xl p-4 cursor-pointer`} onClick={() => setShowEarningsDetail("week")}><p className={`text-xs ${muted} mb-1`}>{l}</p><p className={`text-xl font-bold ${c}`}>{v}</p></div>
            ))}
          </div>
          {showEarningsDetail && (
            <EarningsDetail
              token={token}
              period={showEarningsDetail as "today" | "week" | "month"}
              onClose={() => setShowEarningsDetail(null)}
            />
          )}
        </div>
      )}

      {/* RATINGS */}
      {activeScreen === "ratings" && (
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <h1 className="text-2xl font-bold mb-4">Ratings & Level</h1>
          <div className="bg-gradient-to-r from-teal-700 to-teal-500 rounded-2xl p-5 mb-5 flex items-center justify-between">
            <div>
              <p className="text-teal-100 text-xs mb-1">Driver level</p>
              <p className="text-white font-bold text-2xl">{tier ? `${tier.tier.charAt(0).toUpperCase()}${tier.tier.slice(1)}` : "Green"}</p>
              {tier?.next_tier && <p className="text-teal-100 text-xs mt-1">{tier.deliveries_for_next} more deliveries (90 days) to reach {tier.next_tier.charAt(0).toUpperCase()}{tier.next_tier.slice(1)}</p>}
            </div>
            <Award className="w-14 h-14 text-yellow-300" />
          </div>
          <div className={`${cardBg} border rounded-2xl mb-4`}>
            <p className="font-bold px-5 pt-4 pb-2">Your numbers</p>
            {([
              ["Completion rate (30 days)", profile?.stats.completion_rate_30d == null ? "No deliveries yet" : `${profile.stats.completion_rate_30d}%`],
              ["Customer rating", profile?.stats.customer_rating == null ? "Not rated yet" : `${profile.stats.customer_rating} ★`],
              ["Deliveries (30 days)", String(profile?.stats.delivered_30d ?? 0)],
              ["Deliveries (90 days)", String(tier?.deliveries_90d ?? 0)],
              ["Lifetime deliveries", String(profile?.stats.delivered_total ?? 0)],
            ] as [string, string][]).map(([l,v])=>(
              <div key={l} className={`flex justify-between items-center px-5 py-3 border-t ${darkMode?"border-gray-800":"border-gray-100"}`}>
                <span className={`text-sm ${muted}`}>{l}</span><span className="font-bold text-sm">{v}</span>
              </div>
            ))}
          </div>
          <p className={`text-xs ${muted}`}>Levels go Green, Silver, Gold, Platinum based on deliveries in the last 90 days. Levels drop slowly: at most one step per month.</p>
        </div>
      )}

      {/* ACCOUNT */}
      {activeScreen === "account" && (
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <DriverAccount darkMode={darkMode} setDarkMode={setDarkMode} token={token} profile={profile} onProfileChange={loadAccount}
            lifetimeEarnings={earnings.lifetime} tier={tier} prefs={preferences} setPrefs={setPreferences} onLogout={logout} />
        </div>
      )}

      {/* BOTTOM NAV */}
      <div className={`${cardBg} border-t flex z-20`}>
        <NavBtn icon={Home} label="Home" screen="home" />
        <NavBtn icon={Calendar} label="Schedule" screen="schedule" />
        <NavBtn icon={DollarSign} label="Earnings" screen="earnings" />
        <NavBtn icon={Star} label="Ratings" screen="ratings" />
        <NavBtn icon={User} label="Account" screen="account" />
      </div>

      {/* PHOTO MODAL */}
      <AnimatePresence>
        {showPhotoModal && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/70 z-50 flex items-end">
            <motion.div initial={{ y: 300 }} animate={{ y: 0 }} exit={{ y: 300 }} className={`w-full ${darkMode?"bg-gray-900":"bg-white"} rounded-t-3xl p-6`}>
              <h3 className="text-xl font-bold mb-2">Confirm Delivery</h3>
              <p className={`text-sm ${muted} mb-4`}>Take a photo or confirm handoff</p>
              <div className={`aspect-video ${darkMode?"bg-gray-800":"bg-gray-100"} rounded-2xl flex items-center justify-center mb-4 border-2 border-dashed ${darkMode?"border-gray-700":"border-gray-300"}`}>
                <div className="text-center"><Camera className={`w-10 h-10 mx-auto mb-2 ${muted}`} /><p className={`text-sm ${muted}`}>Photo proof (optional)</p></div>
              </div>
              <button onClick={() => { setShowPhotoModal(false); updateJobStatus("delivered"); }} className="w-full py-4 rounded-2xl bg-teal-600 text-white font-bold mb-3 flex items-center justify-center gap-2"><CheckCircle className="w-5 h-5" />Delivery Complete</button>
              <button onClick={() => setShowPhotoModal(false)} className={`w-full py-3 rounded-2xl ${darkMode?"bg-gray-800 text-gray-300":"bg-gray-100 text-gray-600"} font-medium`}>Cancel</button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
