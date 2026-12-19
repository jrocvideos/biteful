import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useParams } from 'react-router-dom';
import { io } from 'socket.io-client';

const API_URL = (import.meta as any).env?.VITE_API_URL || 'https://api.boufet.com';
const TOKEN_KEY = 'boufet_kds_session';
const CACHE_KEY = 'boufet_kds_last_orders';
const PREFS_KEY = 'boufet_kds_prefs';
const PENDING_KEY = 'boufet_kds_pending';
const SUPPORT_EMAIL = (import.meta as any).env?.VITE_SUPPORT_EMAIL || 'support@boufet.com';
const SUPPORT_PHONE = (import.meta as any).env?.VITE_SUPPORT_PHONE || '';
// Chrome's "Install app" prompt, kept so our own button can show it.
let installEvent: any = null;
if (typeof window !== 'undefined') window.addEventListener('beforeinstallprompt', (e: any) => { e.preventDefault(); installEvent = e; window.dispatchEvent(new Event('kds-installable')); });
const useInstall = () => {
  const [can, setCan] = useState(!!installEvent);
  useEffect(() => { const on = () => setCan(!!installEvent); window.addEventListener('kds-installable', on); window.addEventListener('appinstalled', on); return () => { window.removeEventListener('kds-installable', on); window.removeEventListener('appinstalled', on); }; }, []);
  return can ? async () => { const e = installEvent; installEvent = null; setCan(false); await e.prompt(); } : null;
};
type Pending = { qid: string; path: string; body?: unknown; at: number };
const uuid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16)));

type Item = { id: string; name: string; quantity: number; special_instructions?: string | null };
type KOrder = {
  kind: 'delivery' | 'ticket'; source: string; label?: string | null;
  id: string; status: string; created_at: string; accepted_at?: string | null; customer_name: string;
  delivery_type: string; special_instructions?: string | null;
  allergies?: string | null; allergy_flags: string[]; allergy_checked_at?: string | null;
  prep_minutes?: number | null; ready_by?: string | null; items: Item[];
};
type Session = { token: string; restaurant_id: string; name: string };
type Lang = 'en' | 'fr';
type Theme = 'dark' | 'boufet';

// ---------------- words (English / Canadian French) ----------------
const EN = {
  kitchen: 'Boufet Kitchen', enterPin: "Enter your restaurant's 6-digit kitchen PIN", noPin: "Don't have a PIN?",
  noConn: 'No connection. Check the Wi-Fi.', wrongPin: 'Wrong PIN', install: 'Install app', askSupport: 'Ask Boufet support',
  howInstall: 'To put this on the home screen: open Chrome\u2019s menu (\u22ee) and tap \u201cInstall app\u201d or \u201cAdd to Home screen\u201d.',
  colNew: 'New', colCook: 'Cooking', colReady: 'Ready', emptyNew: 'No new orders', emptyCook: 'Kitchen is clear', emptyReady: 'Nothing waiting',
  live: 'Live', reconnecting: 'Reconnecting… (checking every 15 s)', late: 'late', signOut: 'Sign out', sound: 'Sound', on: 'On', off: 'Off',
  recall: 'Recall', menu: 'Sold out', help: 'Help', newTicket: '+ New ticket', all: 'All',
  justNow: 'just now', minAgo: (n: number) => `${n} min ago`, toReady: 'to ready', allergy: 'Allergy', readAllergy: "I've read the allergy note",
  readByKitchen: 'Read by the kitchen ✓', acceptIn: 'Accept · ready in', readToAccept: 'Read the allergy note to accept.', cant: "Can't make it",
  whyCant: "Why can't you make it? The customer gets a full refund.", otherReason: 'Other reason…', send: 'Send', back: 'Back',
  ready: 'Ready ✓', served: 'Served ✓', pickedUp: 'Picked up ✓', cancelTicket: 'Cancel ticket', note: 'Note', min: 'min',
  waitingDriver: 'Waiting for driver', driverOnWay: 'Driver on the way', driverHere: 'Driver is here', pickedUpBy: 'Picked up',
  offline: (t: string) => `OFFLINE — showing orders from ${t}. Keep cooking; new orders will appear when the internet is back.`,
  cantRefresh: "Couldn't refresh orders", noConnTry: 'No connection. Try again.',
  ntTitle: 'New ticket', ntFrom: "Where's it from?", ntLabel: 'Table, name or order #', ntItems: 'Items', ntItem: 'Item', ntQty: 'Qty',
  ntAdd: '+ Add item', ntAllergies: 'Allergies (if any)', ntNote: 'Note for the kitchen', ntSend: 'Send to kitchen', cancel: 'Cancel',
  soldTitle: 'Sold out today', soldHelp: "Tap an item to mark it sold out. Customers can't order it until you turn it back on.",
  available: 'Available', soldOut: 'Sold out', loading: 'Loading…',
  helpTitle: 'Help', callUs: (p: string) => `Call Boufet: ${p}`, stuck: "Still stuck? We'll call you back.", whatsWrong: "What's wrong?",
  phone: 'Phone number to call back', requestCall: 'Request a call', sent: "Sent. We'll call you shortly.", close: 'Close',
  askFixed: (ref: string) => `Help request #${ref}: is it working now?`, yesFixed: 'Yes, fixed', stillBroken: 'Still broken',
  thanksFixed: 'Great. Request closed.', escalatedMsg: "We've flagged it as urgent. Expect a call soon.",
  helpEmail: 'Email for updates (optional)', sentRef: (ref: string, mailed: boolean) => `Sent (#${ref}). We'll call you back.${mailed ? ' A confirmation with quick fixes is in your email.' : ''}`,
  nothingToRecall: 'Nothing to recall',
  savedOffline: (n: number) => `${n} tap${n === 1 ? '' : 's'} saved on this tablet. ${n === 1 ? 'It' : 'They'} will sync when the internet is back.`,
  syncing: (n: number) => `Back online. Syncing ${n} saved tap${n === 1 ? '' : 's'}…`, skipped: (n: number) => `${n} saved tap${n === 1 ? ' was' : 's were'} already done on another screen.`,
  needsInternet: 'This needs the internet. Try again when it is back.',
  plan: { partner: 'Partner', premium: 'Premium', enterprise: 'Enterprise' } as Record<string, string>,
  upTitle: 'Boufet Kitchen Premium', upBody: 'Put every order on one screen and keep working when the internet drops.',
  upList: ['Dine-in, takeout, phone, catering and room-service tickets', "Orders from your own register or ordering system", 'Served and Recall buttons', 'Offline mode: every tap saved on the tablet and synced later'],
  upEnt: 'Enterprise adds an in-restaurant hub so every screen and register keeps talking with no internet, plus multi-location reports and a service agreement.',
  upCta: 'Ask Boufet to upgrade',
  fixes: [['OFFLINE banner', 'Keep cooking from the tickets on screen. Check the Wi-Fi. It reconnects by itself.'],
    ['No chime', 'Tap Sound to On and turn up the tablet volume.'], ['Screen frozen', 'Reload the page. Orders are saved on Boufet.'],
    ['Locked out', 'Too many wrong PINs locks the screen for 15 minutes.'], ['Accept is greyed out', "Read the allergy note and tap \u201cI've read\u201d."],
    ['Order looks missing', 'If no screen shows an order within 60 seconds, Boufet support is alerted.']] as [string, string][],
};
const FR: typeof EN = {
  kitchen: 'Cuisine Boufet', enterPin: 'Entrez le NIP de cuisine à 6 chiffres de votre restaurant', noPin: 'Pas de NIP?',
  noConn: 'Pas de connexion. Vérifiez le Wi-Fi.', wrongPin: 'NIP incorrect', install: "Installer l'appli", askSupport: 'Écrire au soutien Boufet',
  howInstall: "Pour l'ajouter à l'écran d'accueil : ouvrez le menu de Chrome (\u22ee) et touchez « Installer l'application » ou « Ajouter à l'écran d'accueil ».",
  colNew: 'Nouvelles', colCook: 'En préparation', colReady: 'Prêtes', emptyNew: 'Aucune nouvelle commande', emptyCook: 'La cuisine est libre', emptyReady: 'Rien en attente',
  live: 'En ligne', reconnecting: 'Reconnexion… (vérification aux 15 s)', late: 'en retard', signOut: 'Déconnexion', sound: 'Son', on: 'Activé', off: 'Coupé',
  recall: 'Rappeler', menu: 'Épuisés', help: 'Aide', newTicket: '+ Nouveau bon', all: 'Tout',
  justNow: "à l'instant", minAgo: (n: number) => `il y a ${n} min`, toReady: 'avant prêt', allergy: 'Allergie', readAllergy: "J'ai lu la note d'allergie",
  readByKitchen: 'Lu par la cuisine ✓', acceptIn: 'Accepter · prêt dans', readToAccept: "Lisez la note d'allergie pour accepter.", cant: 'Impossible',
  whyCant: 'Pourquoi est-ce impossible? Le client est remboursé en entier.', otherReason: 'Autre raison…', send: 'Envoyer', back: 'Retour',
  ready: 'Prêt ✓', served: 'Servi ✓', pickedUp: 'Récupéré ✓', cancelTicket: 'Annuler le bon', note: 'Note', min: 'min',
  waitingDriver: 'En attente du livreur', driverOnWay: 'Livreur en route', driverHere: 'Le livreur est arrivé', pickedUpBy: 'Récupérée',
  offline: (t: string) => `HORS LIGNE — commandes affichées depuis ${t}. Continuez à cuisiner; les nouvelles commandes apparaîtront au retour d'Internet.`,
  cantRefresh: "Impossible d'actualiser les commandes", noConnTry: 'Pas de connexion. Réessayez.',
  ntTitle: 'Nouveau bon', ntFrom: 'Provenance', ntLabel: 'Table, nom ou no de commande', ntItems: 'Articles', ntItem: 'Article', ntQty: 'Qté',
  ntAdd: '+ Ajouter un article', ntAllergies: "Allergies (s'il y a lieu)", ntNote: 'Note pour la cuisine', ntSend: 'Envoyer en cuisine', cancel: 'Annuler',
  soldTitle: "Épuisés aujourd'hui", soldHelp: "Touchez un article pour l'indiquer épuisé. Les clients ne peuvent plus le commander jusqu'à ce que vous le réactiviez.",
  available: 'Disponible', soldOut: 'Épuisé', loading: 'Chargement…',
  helpTitle: 'Aide', callUs: (p: string) => `Appelez Boufet : ${p}`, stuck: 'Toujours bloqué? On vous rappelle.', whatsWrong: 'Quel est le problème?',
  phone: 'Numéro où vous rappeler', requestCall: 'Demander un appel', sent: 'Envoyé. On vous rappelle sous peu.', close: 'Fermer',
  askFixed: (ref: string) => `Demande d'aide n° ${ref} : ça fonctionne maintenant?`, yesFixed: 'Oui, réglé', stillBroken: 'Toujours en panne',
  thanksFixed: 'Parfait. Demande fermée.', escalatedMsg: 'Marquée urgente. On vous appelle sous peu.',
  helpEmail: 'Courriel pour le suivi (facultatif)', sentRef: (ref: string, mailed: boolean) => `Envoyé (n° ${ref}). On vous rappelle.${mailed ? ' Une confirmation avec des solutions rapides est dans vos courriels.' : ''}`,
  nothingToRecall: 'Rien à rappeler',
  savedOffline: (n: number) => `${n} action${n === 1 ? '' : 's'} sauvegardée${n === 1 ? '' : 's'} sur cette tablette. Synchronisation au retour d'Internet.`,
  syncing: (n: number) => `De retour en ligne. Synchronisation de ${n} action${n === 1 ? '' : 's'}…`, skipped: (n: number) => `${n} action${n === 1 ? ' était' : 's étaient'} déjà faite${n === 1 ? '' : 's'} sur un autre écran.`,
  needsInternet: "Ceci nécessite Internet. Réessayez à son retour.",
  plan: { partner: 'Partenaire', premium: 'Premium', enterprise: 'Entreprise' } as Record<string, string>,
  upTitle: 'Cuisine Boufet Premium', upBody: "Toutes les commandes sur un seul écran, et on continue de travailler quand Internet tombe.",
  upList: ['Bons sur place, à emporter, téléphone, traiteur et service aux chambres', 'Commandes de votre propre caisse ou système de commande', 'Boutons Servi et Rappeler', "Mode hors ligne : chaque action est sauvegardée sur la tablette et synchronisée ensuite"],
  upEnt: "Entreprise ajoute un relais sur place pour que les écrans et la caisse continuent de communiquer sans Internet, avec rapports multi-établissements et entente de service.",
  upCta: 'Demander la mise à niveau à Boufet',
  fixes: [['Bandeau HORS LIGNE', "Continuez avec les bons à l'écran. Vérifiez le Wi-Fi. La connexion revient d'elle-même."],
    ['Pas de son', 'Mettez Son sur Activé et montez le volume de la tablette.'], ['Écran figé', 'Rechargez la page. Les commandes sont sauvegardées chez Boufet.'],
    ['Écran verrouillé', "Trop de NIP erronés bloquent l'écran 15 minutes."], ['Accepter est grisé', "Lisez la note d'allergie et touchez « J'ai lu »."],
    ['Commande manquante', "Si aucun écran n'affiche une commande en 60 secondes, le soutien Boufet est alerté."]],
};
const SOURCES: Record<string, { en: string; fr: string; color: string }> = {
  boufet: { en: 'Boufet delivery', fr: 'Livraison Boufet', color: '#0d9488' },
  dine_in: { en: 'Dine-in', fr: 'Sur place', color: '#7c3aed' },
  takeout: { en: 'Takeout', fr: 'À emporter', color: '#2563eb' },
  phone: { en: 'Phone', fr: 'Téléphone', color: '#db2777' },
  other_app: { en: 'Other app', fr: 'Autre appli', color: '#ea580c' },
  catering: { en: 'Catering', fr: 'Traiteur', color: '#a16207' },
  room_service: { en: 'Room service', fr: 'Service aux chambres', color: '#9333ea' },
};
const REASONS_FR: Record<string, string> = { 'Item unavailable': 'Article non disponible', 'Out of ingredients': 'Ingrédients épuisés',
  'Kitchen too busy': 'Cuisine débordée', 'Closing soon': 'Fermeture imminente', 'Kitchen issue': 'Problème en cuisine', 'Order too large': 'Commande trop grosse' };
const ALLERGEN_FR: Record<string, string> = { peanut: 'arachides', 'tree nuts': 'noix', 'milk / dairy': 'lait', egg: 'œufs', 'wheat / gluten': 'blé / gluten',
  soy: 'soja', sesame: 'sésame', fish: 'poisson', shellfish: 'fruits de mer', mustard: 'moutarde', sulphites: 'sulfites', 'allergy (see note)': 'allergie (voir la note)' };

// ---------------- themes: Dark, or Boufet (warm cream + Boufet teal) ----------------
const THEMES: Record<Theme, CSSProperties> = {
  dark: { '--k-bg': '#020617', '--k-head': '#0f172a', '--k-head-text': '#f8fafc', '--k-card': '#0f172a', '--k-line': '#334155', '--k-text': '#f8fafc',
    '--k-muted': '#94a3b8', '--k-chip': '#1e293b', '--k-accent': '#14b8a6', '--k-on-accent': '#042f2e' } as CSSProperties,
  boufet: { '--k-bg': '#f6f1ea', '--k-head': '#0b7d71', '--k-head-text': '#ffffff', '--k-card': '#ffffff', '--k-line': '#ddd3c6', '--k-text': '#1c1917',
    '--k-muted': '#6b625a', '--k-chip': '#eee7dd', '--k-accent': '#0b8a7c', '--k-on-accent': '#ffffff' } as CSSProperties,
};

const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k: string, v: unknown) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const shortId = (o: KOrder) => (o.kind === 'ticket' && o.label ? o.label : `#${o.id.replace(/-/g, '').slice(0, 4).toUpperCase()}`);
const mins = (ms: number) => Math.round(ms / 60000);
const NEW = ['pending_payment', 'incoming', 'paid', 'confirmed'];
const WITH_DRIVER = ['driver_assigned', 'picked_up', 'out_for_delivery', 'arrived'];
const base = (o: KOrder) => (o.kind === 'ticket' ? `/api/kitchen/tickets/${o.id}` : `/api/kitchen/orders/${o.id}`);
const btn = 'min-h-12 rounded-xl font-bold disabled:opacity-40';

// ---------------- PIN sign-in ----------------
const PinLogin = ({ onDone, t, lang, setLang }: { onDone: (s: Session) => void; t: typeof EN; lang: Lang; setLang: (l: Lang) => void }) => {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const install = useInstall();
  const go = async (p: string) => {
    setBusy(true); setErr('');
    try {
      const r = await fetch(`${API_URL}/api/kds/verify-pin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: p }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || t.wrongPin); setPin(''); return; }
      const s = { token: d.token, restaurant_id: d.restaurant_id, name: d.name };
      store.set(TOKEN_KEY, s); onDone(s);
    } catch { setErr(t.noConn); } finally { setBusy(false); }
  };
  const press = (k: string) => {
    if (busy) return;
    if (k === '⌫') { setPin((p) => p.slice(0, -1)); return; }
    if (k === 'OK') { if (pin.length === 6) go(pin); return; }
    setPin((p) => (p.length < 6 ? p + k : p));
  };
  return (
    <main className="min-h-screen bg-[var(--k-bg)] text-[var(--k-text)] flex items-center justify-center p-6">
      <div className="w-full max-w-sm text-center">
        <div className="flex justify-end mb-2 gap-1">
          {(['en', 'fr'] as Lang[]).map((l) => (
            <button key={l} onClick={() => setLang(l)} className={`rounded-lg px-3 py-1 text-sm font-bold ${lang === l ? 'bg-[var(--k-accent)] text-[var(--k-on-accent)]' : 'bg-[var(--k-chip)]'}`}>{l.toUpperCase()}</button>
          ))}
        </div>
        <div className="mx-auto mb-4 h-14 w-14 rounded-2xl bg-[var(--k-accent)] flex items-center justify-center text-2xl font-black text-[var(--k-on-accent)]">B</div>
        <h1 className="text-2xl font-bold">{t.kitchen}</h1>
        <p className="mt-1 text-[var(--k-muted)]">{t.enterPin}</p>
        <div className="my-6 flex justify-center gap-3 h-6">
          {Array.from({ length: 6 }).map((_, i) => <span key={i} className={`h-4 w-4 rounded-full ${i < pin.length ? 'bg-[var(--k-accent)]' : 'bg-[var(--k-line)]'}`} />)}
        </div>
        {err && <p className="mb-4 text-red-500 font-medium">{err}</p>}
        <div className="grid grid-cols-3 gap-3">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'].map((k) => (
            <button key={k} onClick={() => press(k)} disabled={busy || (k === 'OK' && pin.length !== 6)} aria-label={k === '⌫' ? 'Delete' : k}
              className={`h-16 rounded-2xl text-2xl font-bold ${k === 'OK' ? 'bg-[var(--k-accent)] text-[var(--k-on-accent)]' : 'bg-[var(--k-chip)]'} disabled:opacity-50`}>{k}</button>
          ))}
        </div>
        <p className="mt-6 text-sm text-[var(--k-muted)]">{t.noPin}{' '}
          <a href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Kitchen PIN')}`} className="font-bold text-[var(--k-accent)] underline">{t.askSupport}</a>
          {' · '}<a href={`mailto:${SUPPORT_EMAIL}`} className="underline">{SUPPORT_EMAIL}</a>
          {SUPPORT_PHONE && <>{' · '}<a href={`tel:${SUPPORT_PHONE}`} className="underline">{SUPPORT_PHONE}</a></>}</p>
        {install && <button onClick={install} className="mt-4 min-h-12 w-full rounded-xl border-2 border-[var(--k-accent)] font-bold text-[var(--k-accent)]">⬇ {t.install}</button>}
      </div>
    </main>
  );
};

// ---------------- one ticket ----------------
const Ticket = ({ o, now, reasons, prepChoices, act, t, lang }: {
  o: KOrder; now: number; reasons: string[]; prepChoices: number[]; t: typeof EN; lang: Lang;
  act: (path: string, body?: unknown) => Promise<string | null>;
}) => {
  const [rejecting, setRejecting] = useState(false);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const isNew = NEW.includes(o.status);
  const cooking = o.status === 'preparing';
  const hasAllergy = o.allergy_flags.length > 0;
  const allergyOk = !!o.allergy_checked_at;
  const age = mins(now - new Date(o.created_at).getTime());
  const left = o.ready_by ? mins(new Date(o.ready_by).getTime() - now) : null;
  const late = cooking && left !== null && left < 0;
  const src = SOURCES[o.source] || SOURCES.other_app;
  const reasonText = (r: string) => (lang === 'fr' ? REASONS_FR[r] || r : r);
  const flags = o.allergy_flags.map((f) => (lang === 'fr' ? ALLERGEN_FR[f] || f : f)).join(', ');
  const who = o.kind === 'ticket' ? (o.customer_name && o.customer_name !== o.label ? o.customer_name : '') : o.customer_name;

  const run = async (path: string, body?: unknown) => { setBusy(true); setErr(''); const e = await act(path, body); if (e) setErr(e); setBusy(false); };
  const border = (hasAllergy && !allergyOk) || late ? 'border-red-500' : isNew ? (age >= 3 ? 'border-amber-400 animate-pulse' : 'border-amber-400') : cooking ? 'border-sky-500' : 'border-emerald-500';
  const driverLabel: Record<string, string> = { ready: t.waitingDriver, ready_for_pickup: t.waitingDriver, driver_assigned: t.driverOnWay, arrived: t.driverHere, picked_up: t.pickedUpBy, out_for_delivery: t.pickedUpBy };
  return (
    <article className={`rounded-2xl border-2 ${border} bg-[var(--k-card)] p-4 flex flex-col gap-3 shadow-sm`}>
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="inline-block rounded-full px-2.5 py-0.5 text-xs font-black uppercase tracking-wide text-white mb-1" style={{ background: src.color }}>{src[lang]}</span>
          <div className="text-2xl font-black tracking-tight truncate">{shortId(o)} {who && <span className="text-lg font-semibold text-[var(--k-muted)]">{who}</span>}</div>
          <div className="text-sm text-[var(--k-muted)]">{age < 1 ? t.justNow : t.minAgo(age)}</div>
        </div>
        {cooking && left !== null && (
          <div className={`text-right ${late ? 'text-red-500' : left <= 3 ? 'text-amber-500' : 'text-sky-500'}`}>
            <div className="text-3xl font-black tabular-nums">{late ? `+${-left}` : left}<span className="text-base font-bold"> {t.min}</span></div>
            <div className="text-xs font-semibold uppercase">{late ? t.late : t.toReady}</div>
          </div>
        )}
      </header>

      {hasAllergy && (
        <div className={`rounded-xl p-3 ${allergyOk ? 'bg-red-500/10 border border-red-500/40 text-[var(--k-text)]' : 'bg-red-600 text-white'}`}>
          <div className="font-black uppercase tracking-wide">⚠ {t.allergy}: {flags}</div>
          {o.allergies && <div className="mt-1 font-semibold">"{o.allergies}"</div>}
          {!allergyOk
            ? <button disabled={busy} onClick={() => run(`${base(o)}/allergy-checked`)} className="mt-2 w-full min-h-12 rounded-lg bg-white text-red-700 font-black">{t.readAllergy}</button>
            : <div className="mt-1 text-xs text-red-500">{t.readByKitchen}</div>}
        </div>
      )}

      <ul className="flex flex-col gap-1.5">
        {o.items.map((it) => (
          <li key={it.id}>
            <div className="text-lg"><span className="font-black text-[var(--k-accent)] mr-2">{it.quantity}×</span><span className="font-semibold">{it.name}</span></div>
            {it.special_instructions && <div className="ml-8 text-amber-600 font-semibold">↳ {it.special_instructions}</div>}
          </li>
        ))}
      </ul>
      {o.special_instructions && <div className="rounded-lg bg-amber-400/15 p-2 text-amber-700 font-semibold">{t.note}: {o.special_instructions}</div>}
      {err && <div className="text-red-500 text-sm font-medium">{err}</div>}

      {isNew && !rejecting && (
        <div>
          <div className="text-xs font-bold uppercase text-[var(--k-muted)] mb-1.5">{t.acceptIn}</div>
          <div className="grid grid-cols-5 gap-1.5">
            {prepChoices.filter((m) => m >= 10 && m <= 45 && m !== 25).map((m) => (
              <button key={m} disabled={busy || (hasAllergy && !allergyOk)} onClick={() => run(`${base(o)}/accept`, { prep_minutes: m })}
                className="min-h-14 rounded-xl bg-[var(--k-accent)] text-[var(--k-on-accent)] text-xl font-black leading-none disabled:opacity-30">{m}<span className="block text-[10px] font-bold uppercase">{t.min}</span></button>
            ))}
          </div>
          {hasAllergy && !allergyOk && <div className="mt-1 text-xs text-red-500">{t.readToAccept}</div>}
          <button disabled={busy} onClick={() => setRejecting(true)} className="mt-2 w-full min-h-11 rounded-xl border border-[var(--k-line)] text-[var(--k-muted)] font-semibold">{o.kind === 'ticket' ? t.cancelTicket : t.cant}</button>
        </div>
      )}

      {isNew && rejecting && o.kind === 'delivery' && (
        <div className="rounded-xl bg-[var(--k-chip)] p-3">
          <div className="font-bold mb-2">{t.whyCant}</div>
          <div className="grid grid-cols-2 gap-2">
            {reasons.filter((r) => r !== 'Other').map((r) => (
              <button key={r} disabled={busy} onClick={() => run(`${base(o)}/reject`, { reason: r })} className="min-h-12 rounded-lg bg-[var(--k-card)] border border-[var(--k-line)] hover:bg-red-600 hover:text-white font-semibold text-sm">{reasonText(r)}</button>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <input value={other} onChange={(e) => setOther(e.target.value)} placeholder={t.otherReason} maxLength={200} className="flex-1 min-h-12 rounded-lg bg-[var(--k-card)] border border-[var(--k-line)] px-3" />
            <button disabled={busy || !other.trim()} onClick={() => run(`${base(o)}/reject`, { reason: 'Other', note: other })} className="min-h-12 px-4 rounded-lg bg-red-600 text-white font-bold disabled:opacity-40">{t.send}</button>
          </div>
          <button onClick={() => setRejecting(false)} className="mt-2 w-full min-h-11 rounded-lg text-[var(--k-muted)]">{t.back}</button>
        </div>
      )}
      {isNew && rejecting && o.kind === 'ticket' && (
        <div className="grid grid-cols-2 gap-2">
          <button disabled={busy} onClick={() => run(`${base(o)}/cancel`, { reason: 'Cancelled by kitchen' })} className={`${btn} bg-red-600 text-white`}>{t.cancelTicket}</button>
          <button onClick={() => setRejecting(false)} className={`${btn} bg-[var(--k-chip)]`}>{t.back}</button>
        </div>
      )}

      {cooking && (
        <div className="grid grid-cols-3 gap-2">
          <button disabled={busy} onClick={() => run(`${base(o)}/more-time`, { minutes: 5 })} className="min-h-14 rounded-xl bg-[var(--k-chip)] font-bold">+5 {t.min}</button>
          <button disabled={busy} onClick={() => run(`${base(o)}/ready`)} className="col-span-2 min-h-14 rounded-xl bg-emerald-500 text-slate-950 text-xl font-black">{t.ready}</button>
        </div>
      )}

      {o.status === 'ready' && o.kind === 'ticket' && (
        <button disabled={busy} onClick={() => run(`${base(o)}/done`)} className="min-h-14 rounded-xl bg-emerald-500 text-slate-950 text-xl font-black">{o.source === 'dine_in' || o.source === 'room_service' ? t.served : t.pickedUp}</button>
      )}
      {!isNew && !cooking && o.kind === 'delivery' && (
        <div className="min-h-12 rounded-xl bg-emerald-500/15 text-emerald-600 font-bold flex items-center justify-center">{driverLabel[o.status] || o.status}</div>
      )}
    </article>
  );
};

const Col = ({ title, list, tone, empty, render }: { title: string; list: KOrder[]; tone: string; empty: string; render: (o: KOrder) => JSX.Element }) => (
  <section className="flex flex-col gap-3 min-w-0">
    <h2 className={`flex items-center justify-between text-lg font-black uppercase tracking-wide ${tone}`}>{title}<span className="rounded-full bg-[var(--k-chip)] px-3 py-0.5 text-base text-[var(--k-text)]">{list.length}</span></h2>
    {list.map(render)}
    {!list.length && <div className="rounded-2xl border border-dashed border-[var(--k-line)] py-10 text-center text-[var(--k-muted)]">{empty}</div>}
  </section>
);

// ---------------- side sheets ----------------
const Sheet = ({ title, onClose, children, t }: { title: string; onClose: () => void; children: React.ReactNode; t: typeof EN }) => (
  <div className="fixed top-0 right-0 bottom-0 left-0 z-30 bg-black/50 flex justify-end" onClick={onClose}>
    <div role="dialog" aria-label={title} className="h-full w-full max-w-md bg-[var(--k-card)] text-[var(--k-text)] p-5 overflow-y-auto" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between mb-4"><h2 className="text-2xl font-black">{title}</h2><button onClick={onClose} className="min-h-11 px-4 rounded-lg bg-[var(--k-chip)] font-semibold">{t.close}</button></div>
      {children}
    </div>
  </div>
);

const NewTicketSheet = ({ onClose, act, t, lang, sources }: { onClose: () => void; act: (p: string, b?: unknown) => Promise<string | null>; t: typeof EN; lang: Lang; sources: string[] }) => {
  const [source, setSource] = useState('dine_in');
  const [label, setLabel] = useState('');
  const [items, setItems] = useState([{ name: '', quantity: 1, note: '' }]);
  const [allergies, setAllergies] = useState('');
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const setItem = (i: number, k: string, v: string | number) => setItems((xs) => xs.map((x, n) => (n === i ? { ...x, [k]: v } : x)));
  const submit = async () => {
    setBusy(true); setErr('');
    const e = await act('/api/kitchen/tickets', { id: uuid(), source, label: label.trim() || null, items: items.filter((i) => i.name.trim()), allergies: allergies.trim() || null, notes: notes.trim() || null });
    setBusy(false); if (e) setErr(e); else onClose();
  };
  const input = 'min-h-12 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] px-3';
  return (
    <Sheet title={t.ntTitle} onClose={onClose} t={t}>
      <div className="text-sm font-bold text-[var(--k-muted)] mb-1">{t.ntFrom}</div>
      <div className="grid grid-cols-2 gap-2 mb-4">
        {sources.map((s) => (
          <button key={s} onClick={() => setSource(s)} className={`min-h-12 rounded-lg font-semibold border-2 ${source === s ? 'border-[var(--k-accent)] bg-[var(--k-accent)] text-[var(--k-on-accent)]' : 'border-[var(--k-line)]'}`}>{(SOURCES[s] || SOURCES.other_app)[lang]}</button>
        ))}
      </div>
      <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder={t.ntLabel} className={`${input} w-full mb-4`} />
      <div className="text-sm font-bold text-[var(--k-muted)] mb-1">{t.ntItems}</div>
      {items.map((it, i) => (
        <div key={i} className="mb-2 grid grid-cols-[4rem_1fr] gap-2">
          <input type="number" min={1} max={99} value={it.quantity} onChange={(e) => setItem(i, 'quantity', Number(e.target.value))} aria-label={t.ntQty} className={input} />
          <input value={it.name} onChange={(e) => setItem(i, 'name', e.target.value)} maxLength={120} placeholder={t.ntItem} className={input} />
          <input value={it.note} onChange={(e) => setItem(i, 'note', e.target.value)} maxLength={200} placeholder={t.note} className={`${input} col-start-2 text-sm min-h-10`} />
        </div>
      ))}
      <button onClick={() => setItems((xs) => [...xs, { name: '', quantity: 1, note: '' }])} className={`${btn} w-full bg-[var(--k-chip)] mb-4`}>{t.ntAdd}</button>
      <input value={allergies} onChange={(e) => setAllergies(e.target.value)} maxLength={300} placeholder={t.ntAllergies} className={`${input} w-full mb-2 border-red-400`} />
      <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder={t.ntNote} className={`${input} w-full mb-4`} />
      {err && <p className="text-red-500 mb-2">{err}</p>}
      <div className="grid grid-cols-2 gap-2">
        <button onClick={onClose} className={`${btn} bg-[var(--k-chip)]`}>{t.cancel}</button>
        <button disabled={busy || !items.some((i) => i.name.trim())} onClick={submit} className={`${btn} bg-[var(--k-accent)] text-[var(--k-on-accent)]`}>{t.ntSend}</button>
      </div>
    </Sheet>
  );
};

const SoldOutSheet = ({ onClose, session, t }: { onClose: () => void; session: Session; t: typeof EN }) => {
  const [items, setItems] = useState<{ id: string; name: string; category?: string; is_available: boolean }[] | null>(null);
  const [err, setErr] = useState('');
  const h = { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' };
  useEffect(() => { fetch(`${API_URL}/api/kds/menu`, { headers: h }).then((r) => r.json()).then((d) => setItems(Array.isArray(d) ? d : d.items || [])).catch(() => setErr(t.noConnTry)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const flip = async (id: string, available: boolean) => {
    const r = await fetch(`${API_URL}/api/kds/menu/${id}/availability`, { method: 'POST', headers: h, body: JSON.stringify({ available }) }).catch(() => null);
    if (r?.ok) setItems((xs) => (xs || []).map((x) => (x.id === id ? { ...x, is_available: available } : x))); else setErr(t.noConnTry);
  };
  return (
    <Sheet title={t.soldTitle} onClose={onClose} t={t}>
      <p className="text-[var(--k-muted)] mb-4">{t.soldHelp}</p>
      {err && <p className="text-red-500 mb-2">{err}</p>}
      {!items && <p>{t.loading}</p>}
      <div className="flex flex-col gap-2">
        {(items || []).map((m) => (
          <button key={m.id} onClick={() => flip(m.id, !m.is_available)} className={`min-h-14 rounded-xl px-4 flex items-center justify-between border-2 ${m.is_available ? 'border-[var(--k-line)]' : 'border-red-500 bg-red-500/10'}`}>
            <span className={`font-semibold text-left ${m.is_available ? '' : 'line-through text-[var(--k-muted)]'}`}>{m.name}</span>
            <span className={`rounded-full px-3 py-1 text-sm font-bold ${m.is_available ? 'bg-emerald-500/20 text-emerald-600' : 'bg-red-600 text-white'}`}>{m.is_available ? t.available : t.soldOut}</span>
          </button>
        ))}
      </div>
    </Sheet>
  );
};

const HelpSheet = ({ onClose, session, t }: { onClose: () => void; session: Session; t: typeof EN }) => {
  const [supportPhone, setSupportPhone] = useState<string | null>(null);
  const [topic, setTopic] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState(() => { try { return localStorage.getItem('boufet_kds_help_email') || ''; } catch { return ''; } });
  const [state, setState] = useState<string>('');
  const [sentMsg, setSentMsg] = useState('');
  const h = { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' };
  useEffect(() => { fetch(`${API_URL}/api/kds/me`, { headers: h }).then((r) => r.json()).then((d) => setSupportPhone(d.support_phone || null)).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    setState('sending');
    const r = await fetch(`${API_URL}/api/kds/help-request`, { method: 'POST', headers: h, body: JSON.stringify({ topic: (topic || 'Kitchen screen').slice(0, 100), details: topic, callback_phone: phone, contact_email: email.trim(), lang: t === FR ? 'fr' : 'en' }) }).catch(() => null);
    const d = r ? await r.json().catch(() => ({})) : {};
    if (r?.ok) { try { if (email.trim()) localStorage.setItem('boufet_kds_help_email', email.trim()); } catch { /* storage off */ } setSentMsg(d.ref ? t.sentRef(d.ref, !!d.emailed) : t.sent); }
    setState(r?.ok ? 'sent' : d.error || t.noConnTry);
  };
  const input = 'min-h-12 w-full rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] px-3 mb-2';
  return (
    <Sheet title={t.helpTitle} onClose={onClose} t={t}>
      {supportPhone && <a href={`tel:${supportPhone}`} className={`${btn} mb-4 flex items-center justify-center bg-[var(--k-accent)] text-[var(--k-on-accent)]`}>{t.callUs(supportPhone)}</a>}
      <a href={`mailto:${SUPPORT_EMAIL}`} className={`${btn} mb-4 flex items-center justify-center border-2 border-[var(--k-accent)] text-[var(--k-accent)]`}>✉ {SUPPORT_EMAIL}</a>
      <p className="mb-4 text-sm text-[var(--k-muted)]">{t.howInstall}</p>
      <div className="flex flex-col gap-2 mb-6">
        {t.fixes.map(([k, v]) => (
          <div key={k} className="rounded-xl bg-[var(--k-chip)] p-3"><div className="font-bold text-amber-600">{k}</div><div>{v}</div></div>
        ))}
      </div>
      <div className="font-bold mb-2">{t.stuck}</div>
      <input value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={300} placeholder={t.whatsWrong} className={input} />
      <input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} placeholder={t.phone} inputMode="tel" className={input} />
      <input value={email} onChange={(e) => setEmail(e.target.value)} maxLength={255} placeholder={t.helpEmail} inputMode="email" type="email" className={input} />
      {state === 'sent' ? <p className="text-emerald-600 font-bold">{sentMsg || t.sent}</p> : (
        <>
          {state && state !== 'sending' && <p className="text-red-500 mb-2">{state}</p>}
          <button disabled={state === 'sending' || phone.replace(/\D/g, '').length < 7} onClick={send} className={`${btn} w-full bg-[var(--k-accent)] text-[var(--k-on-accent)]`}>{t.requestCall}</button>
        </>
      )}
    </Sheet>
  );
};

const UpgradeSheet = ({ onClose, onHelp, t }: { onClose: () => void; onHelp: () => void; t: typeof EN }) => (
  <Sheet title={t.upTitle} onClose={onClose} t={t}>
    <p className="mb-4 text-lg">{t.upBody}</p>
    <ul className="flex flex-col gap-2 mb-4">{t.upList.map((x) => <li key={x} className="rounded-xl bg-[var(--k-chip)] p-3 font-semibold">✓ {x}</li>)}</ul>
    <p className="text-[var(--k-muted)] mb-4">{t.upEnt}</p>
    <button onClick={onHelp} className={`${btn} w-full bg-[var(--k-accent)] text-[var(--k-on-accent)]`}>{t.upCta}</button>
  </Sheet>
);

// What a saved tap does to the screen right away, before the server hears about it.
const applyLocal = (list: KOrder[], path: string, body: any): KOrder[] => {
  const now = Date.now();
  if (path === '/api/kitchen/tickets') {
    const items = (body.items || []).map((i: any, n: number) => ({ id: `${body.id}-${n}`, name: i.name, quantity: i.quantity || 1, special_instructions: i.note || null }));
    return [...list, { kind: 'ticket', source: body.source, label: body.label, id: body.id, status: 'incoming', created_at: new Date(now).toISOString(), customer_name: body.label || '',
      delivery_type: body.source, special_instructions: body.notes, allergies: body.allergies, allergy_flags: body.allergies ? ['allergy (see note)'] : [], items } as KOrder];
  }
  const m = /\/api\/kitchen\/(?:orders|tickets)\/([^/]+)\/([a-z-]+)$/.exec(path);
  if (!m) return list;
  const [, id, action] = m;
  if (['done', 'reject', 'cancel'].includes(action)) return list.filter((o) => o.id !== id);
  return list.map((o) => {
    if (o.id !== id) return o;
    if (action === 'allergy-checked') return { ...o, allergy_checked_at: new Date(now).toISOString() };
    if (action === 'accept') return { ...o, status: 'preparing', prep_minutes: body.prep_minutes, accepted_at: new Date(now).toISOString(), ready_by: new Date(now + body.prep_minutes * 60000).toISOString() };
    if (action === 'more-time') return { ...o, prep_minutes: (o.prep_minutes || 0) + body.minutes, ready_by: new Date(Math.max(new Date(o.ready_by || now).getTime(), now) + body.minutes * 60000).toISOString() };
    if (action === 'ready') return { ...o, status: 'ready' };
    return o;
  });
};

// ---------------- kitchen screen ----------------
export const RestaurantKDS = () => {
  useParams(); // /kds/:slug still opens this; the PIN decides which restaurant
  const [prefs, setPrefs] = useState<{ lang: Lang; theme: Theme; sound: boolean }>(() =>
    store.get(PREFS_KEY, { lang: (typeof navigator !== 'undefined' && navigator.language?.startsWith('fr') ? 'fr' : 'en') as Lang, theme: 'dark' as Theme, sound: true }));
  const setPref = (p: Partial<typeof prefs>) => setPrefs((x) => { const n = { ...x, ...p }; store.set(PREFS_KEY, n); return n; });
  const t = prefs.lang === 'fr' ? FR : EN;
  const [session, setSession] = useState<Session | null>(() => store.get<Session | null>(TOKEN_KEY, null));
  const [orders, setOrders] = useState<KOrder[]>([]);
  const [reasons, setReasons] = useState<string[]>([]);
  const [prepChoices, setPrep] = useState<number[]>([10, 15, 20, 30, 45]);
  const [sources, setSources] = useState<string[]>(['dine_in', 'takeout', 'phone', 'other_app', 'catering', 'room_service']);
  const [filter, setFilter] = useState<string>('all');
  const [sheet, setSheet] = useState<'' | 'new' | 'soldout' | 'help' | 'upgrade'>('');
  const [plan, setPlan] = useState<string>(() => store.get<string>('boufet_kds_plan', 'partner'));
  const [pending, setPending] = useState<Pending[]>(() => store.get<Pending[]>(PENDING_KEY, []));
  const pendingRef = useRef(pending); pendingRef.current = pending;
  const flushing = useRef(false);
  const premium = plan === 'premium' || plan === 'enterprise';
  const savePending = (q: Pending[]) => { store.set(PENDING_KEY, q.length ? q : null); setPending(q); };
  const [online, setOnline] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [toast, setToast] = useState('');
  const [openHelp, setOpenHelp] = useState<{ id: string; ref: string; escalated_at: string | null }[]>([]);
  const [now, setNow] = useState(Date.now());
  const known = useRef<Set<string>>(new Set());
  const reported = useRef<Set<string>>(new Set());
  const loaded = useRef(false);
  const soundRef = useRef(prefs.sound); soundRef.current = prefs.sound;

  const signOut = useCallback(() => { store.set(TOKEN_KEY, null); setSession(null); setOrders([]); known.current = new Set(); loaded.current = false; }, []);

  // Send taps saved while offline, oldest first. Stops at the first network error and tries again on the next refresh.
  const flush = useCallback(async () => {
    if (!session || flushing.current || !pendingRef.current.length) return;
    flushing.current = true; let skipped = 0;
    try {
      setToast(t.syncing(pendingRef.current.length));
      while (pendingRef.current.length) {
        const p = pendingRef.current[0];
        let r: Response;
        try { r = await fetch(`${API_URL}${p.path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` }, body: JSON.stringify(p.body || {}) }); }
        catch { break; }
        if (r.status >= 500) break;
        if (!r.ok) skipped += 1;   // already done on another screen, or no longer possible
        savePending(pendingRef.current.slice(1));
      }
    } finally {
      flushing.current = false;
      setToast(skipped ? t.skipped(skipped) : ''); if (skipped) setTimeout(() => setToast(''), 4000);
    }
  }, [session, t]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    if (!session) return;
    try {
      if (pendingRef.current.length) await flush();
      const r = await fetch(`${API_URL}/api/kitchen/orders`, { headers: { Authorization: `Bearer ${session.token}` } });
      if (r.status === 401 || r.status === 403) { signOut(); return; }
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      const list: KOrder[] = (d.orders || []).map((o: Partial<KOrder>) => ({ ...o, kind: o.kind || 'delivery', source: o.source || 'boufet' }) as KOrder);
      const fresh = list.filter((o) => NEW.includes(o.status) && !known.current.has(o.id));
      if (loaded.current && fresh.length && soundRef.current) new Audio('/sounds/bell.mp3').play().catch(() => {});
      list.forEach((o) => known.current.add(o.id));
      loaded.current = true;
      const showing = list.filter((o) => NEW.includes(o.status) && !reported.current.has(o.id)).map((o) => o.id);
      if (showing.length) fetch(`${API_URL}/api/kitchen/seen`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` }, body: JSON.stringify({ order_ids: showing }) })
        .then((x) => { if (x.ok) showing.forEach((id) => reported.current.add(id)); }).catch(() => {});
      const view = pendingRef.current.reduce((acc, p) => applyLocal(acc, p.path, p.body), list);   // taps still waiting to sync
      store.set(CACHE_KEY, { at: Date.now(), orders: view });
      if (d.plan) { setPlan(d.plan); store.set('boufet_kds_plan', d.plan); }
      setOrders(view); setReasons(d.reject_reasons || []); if (d.prep_choices) setPrep(d.prep_choices); if (d.ticket_sources) setSources(d.ticket_sources);
      setLoadErr(''); setCachedAt(null);
    } catch (e: any) {
      setLoadErr(e.message || 'error');
      const c = store.get<{ at: number; orders: KOrder[] } | null>(CACHE_KEY, null);
      if (c?.orders) { setOrders((prev) => (prev.length ? prev : c.orders)); setCachedAt(c.at); }
    }
  }, [session, signOut, flush]);

  useEffect(() => {
    if (!session) return;
    load();
    const poll = setInterval(load, 15000);          // backup if the live connection drops
    const tick = setInterval(() => setNow(Date.now()), 15000);
    const socket = io(API_URL, { transports: ['websocket', 'polling'], reconnection: true });
    socket.on('connect', () => { setOnline(true); socket.emit('join_restaurant', session.restaurant_id); load(); });
    socket.on('disconnect', () => setOnline(false));
    socket.on('new_order', load);
    socket.on('order_update', load);
    return () => { clearInterval(poll); clearInterval(tick); socket.disconnect(); };
  }, [session, load]);

  const act = useCallback(async (path: string, body?: unknown) => {
    if (!session) return 'Signed out';
    try {
      const r = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` }, body: JSON.stringify(body || {}) });
      const d = await r.json().catch(() => ({}));
      if (r.status === 402) { setSheet('upgrade'); return d.error || 'Premium'; }
      await load();
      return r.ok ? null : (d.error || `Error ${r.status}`);
    } catch {
      // No internet. Premium kitchens keep working: the tap is saved on this tablet and synced later.
      if (!premium || !/^\/api\/kitchen\//.test(path) || path.endsWith('/recall')) return premium ? t.needsInternet : t.noConnTry;
      const q = [...pendingRef.current, { qid: uuid(), path, body, at: Date.now() }];
      savePending(q);
      setOrders((xs) => { const v = applyLocal(xs, path, body); store.set(CACHE_KEY, { at: Date.now(), orders: v }); return v; });
      setLoadErr((e) => e || 'offline');
      return null;
    }
  }, [session, load, t, premium]); // eslint-disable-line react-hooks/exhaustive-deps

  // Make the kitchen screen installable as an app, and keep the tablet from going to sleep while signed in.
  useEffect(() => {
    if (!document.querySelector('link[rel="manifest"]')) {
      const l = document.createElement('link'); l.rel = 'manifest'; l.href = '/kds.webmanifest'; document.head.appendChild(l);
      const m = document.createElement('meta'); m.name = 'theme-color'; m.content = '#0b7d71'; document.head.appendChild(m);
    }
  }, []);
  useEffect(() => {
    if (!session || !('wakeLock' in navigator)) return;
    let lock: any = null;
    const grab = () => { if (document.visibilityState === 'visible') (navigator as any).wakeLock.request('screen').then((l: any) => { lock = l; }).catch(() => {}); };
    grab(); document.addEventListener('visibilitychange', grab);
    return () => { document.removeEventListener('visibilitychange', grab); lock?.release?.().catch?.(() => {}); };
  }, [session]);
  const install = useInstall();

  // Keep the screen openable offline: save this page and its files on the tablet.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/kds-sw.js', { scope: '/' }).then(() => navigator.serviceWorker.ready).then((reg) => {
      const urls = performance.getEntriesByType('resource').map((e) => e.name);
      reg.active?.postMessage({ type: 'kds-cache', shell: location.pathname, urls });
    }).catch(() => {});
    const back = () => load();
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [load]);

  const recall = async () => {
    if (!session) return;
    if (!premium) { setSheet('upgrade'); return; }
    const last = await fetch(`${API_URL}/api/kitchen/tickets/last-done`, { headers: { Authorization: `Bearer ${session.token}` } }).then((r) => r.json()).catch(() => 'offline');
    if (last === 'offline') { setToast(t.needsInternet); setTimeout(() => setToast(''), 2500); return; }
    if (!last?.id) { setToast(t.nothingToRecall); setTimeout(() => setToast(''), 2500); return; }
    await act(`/api/kitchen/tickets/${last.id}/recall`);
  };

  const loadHelp = useCallback(() => {
    if (!session) return;
    fetch(`${API_URL}/api/kds/help-requests/open`, { headers: { Authorization: `Bearer ${session.token}` } })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (Array.isArray(d)) setOpenHelp(d); }).catch(() => {});
  }, [session]);
  useEffect(() => { loadHelp(); const iv = setInterval(loadHelp, 60000); return () => clearInterval(iv); }, [loadHelp]);
  useEffect(() => { if (sheet === '') loadHelp(); }, [sheet, loadHelp]);
  const answerHelp = async (id: string, fixed: boolean) => {
    if (!session) return;
    const r = await fetch(`${API_URL}/api/kds/help-requests/${id}/answer`, { method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ fixed }) }).catch(() => null);
    if (!r?.ok) { setToast(t.noConnTry); setTimeout(() => setToast(''), 2500); return; }
    setToast(fixed ? t.thanksFixed : t.escalatedMsg); setTimeout(() => setToast(''), 3500);
    loadHelp();
  };

  const shown = useMemo(() => orders.filter((o) => filter === 'all' || o.source === filter), [orders, filter]);
  const cols = useMemo(() => ({
    fresh: shown.filter((o) => NEW.includes(o.status)),
    cooking: shown.filter((o) => o.status === 'preparing').sort((a, b) => new Date(a.ready_by || 0).getTime() - new Date(b.ready_by || 0).getTime()),
    out: shown.filter((o) => ['ready', 'ready_for_pickup', ...WITH_DRIVER].includes(o.status)),
  }), [shown]);
  const present = useMemo(() => Array.from(new Set(orders.map((o) => o.source))), [orders]);

  const themeStyle = THEMES[prefs.theme];
  if (!session) return <div style={themeStyle}><PinLogin onDone={setSession} t={t} lang={prefs.lang} setLang={(l) => setPref({ lang: l })} /></div>;

  const lateCount = cols.cooking.filter((o) => o.ready_by && new Date(o.ready_by).getTime() < now).length;
  const render = (o: KOrder) => <Ticket key={o.id} o={o} now={now} reasons={reasons} prepChoices={prepChoices} act={act} t={t} lang={prefs.lang} />;
  const hb = 'min-h-11 rounded-lg px-3 font-semibold bg-black/20';
  const clock = (ms: number) => new Date(ms).toLocaleTimeString(prefs.lang === 'fr' ? 'fr-CA' : 'en-CA', { hour: 'numeric', minute: '2-digit' });

  return (
    <div style={themeStyle} className="min-h-screen bg-[var(--k-bg)] text-[var(--k-text)]">
      <header className="sticky top-0 z-10 bg-[var(--k-head)] text-[var(--k-head-text)] border-b border-[var(--k-line)] px-4 py-3 flex flex-wrap items-center gap-3 justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-10 w-10 rounded-xl bg-[var(--k-accent)] ring-2 ring-white/30 flex items-center justify-center font-black text-[var(--k-on-accent)]">B</div>
          <div className="min-w-0">
            <div className="font-black text-lg truncate">{session.name}</div>
            <div className="text-xs font-semibold flex gap-2 items-center"><span className={online && !loadErr ? 'text-emerald-300' : 'text-red-300'}>● {online && !loadErr ? t.live : t.reconnecting}</span>
              <span className="rounded-full bg-black/25 px-2 py-0.5 uppercase tracking-wide">{t.plan[plan] || plan}</span></div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {lateCount > 0 && <span className="rounded-full bg-red-600 text-white px-3 py-1 font-bold">{lateCount} {t.late}</span>}
          <span className="text-2xl font-black tabular-nums">{clock(now)}</span>
          <button onClick={() => setSheet(premium ? 'new' : 'upgrade')} className="min-h-11 rounded-lg px-3 font-black bg-[var(--k-accent)] text-[var(--k-on-accent)] ring-1 ring-white/40">{t.newTicket}</button>
          <button onClick={recall} className={hb}>↶ {t.recall}</button>
          <button onClick={() => setSheet('soldout')} className={hb}>{t.menu}</button>
          <button onClick={() => setPref({ sound: !prefs.sound })} className={hb}>{prefs.sound ? '🔔' : '🔕'} {t.sound}: {prefs.sound ? t.on : t.off}</button>
          <button onClick={() => setPref({ lang: prefs.lang === 'en' ? 'fr' : 'en' })} className={hb} title="Language / Langue">{prefs.lang === 'en' ? 'FR' : 'EN'}</button>
          <button onClick={() => setPref({ theme: prefs.theme === 'dark' ? 'boufet' : 'dark' })} className={hb} title="Theme">{prefs.theme === 'dark' ? '☀ Boufet' : '☾ Dark'}</button>
          {install && <button onClick={install} className={hb}>⬇ {t.install}</button>}
          <button onClick={() => setSheet('help')} className={hb}>? {t.help}</button>
          <button onClick={signOut} className={hb}>{t.signOut}</button>
        </div>
      </header>
      {loadErr && <div className="bg-red-600 text-white px-4 py-3 font-bold">{cachedAt || pending.length ? t.offline(clock(cachedAt || Date.now())) : `${t.cantRefresh}: ${loadErr}`}</div>}
      {pending.length > 0 && <div className="bg-amber-400 text-slate-950 px-4 py-2 font-bold">💾 {t.savedOffline(pending.length)}</div>}
      {openHelp.map((h) => (
        <div key={h.id} className="bg-sky-600 text-white px-4 py-2 font-bold flex flex-wrap items-center gap-2 justify-between">
          <span>🛟 {h.escalated_at ? t.escalatedMsg : t.askFixed(h.ref)}</span>
          <span className="flex gap-2">
            <button onClick={() => answerHelp(h.id, true)} className="min-h-11 rounded-lg px-4 bg-white text-sky-800">{t.yesFixed}</button>
            {!h.escalated_at && <button onClick={() => answerHelp(h.id, false)} className="min-h-11 rounded-lg px-4 bg-black/25">{t.stillBroken}</button>}
          </span>
        </div>
      ))}
      {present.length > 1 && (
        <nav className="flex flex-wrap gap-2 px-4 pt-3">
          {['all', ...present].map((s) => (
            <button key={s} onClick={() => setFilter(s)} className={`min-h-10 rounded-full px-4 font-bold border-2 ${filter === s ? 'border-[var(--k-accent)] bg-[var(--k-accent)] text-[var(--k-on-accent)]' : 'border-[var(--k-line)]'}`}>
              {s === 'all' ? t.all : (SOURCES[s] || SOURCES.other_app)[prefs.lang]} <span className="opacity-70">{orders.filter((o) => (s === 'all' || o.source === s) && !['ready', 'ready_for_pickup', ...WITH_DRIVER].includes(o.status)).length}</span>
            </button>
          ))}
        </nav>
      )}
      <main className="grid gap-4 p-4 md:grid-cols-3">
        <Col title={t.colNew} list={cols.fresh} tone="text-amber-500" empty={t.emptyNew} render={render} />
        <Col title={t.colCook} list={cols.cooking} tone="text-sky-500" empty={t.emptyCook} render={render} />
        <Col title={t.colReady} list={cols.out} tone="text-emerald-500" empty={t.emptyReady} render={render} />
      </main>
      {toast && <div className="fixed bottom-6 left-1/2 -translate-x-1/2 rounded-xl bg-black/80 text-white px-5 py-3 font-semibold">{toast}</div>}
      {sheet === 'new' && <NewTicketSheet onClose={() => setSheet('')} act={act} t={t} lang={prefs.lang} sources={sources} />}
      {sheet === 'soldout' && <SoldOutSheet onClose={() => setSheet('')} session={session} t={t} />}
      {sheet === 'help' && <HelpSheet onClose={() => setSheet('')} session={session} t={t} />}
      {sheet === 'upgrade' && <UpgradeSheet onClose={() => setSheet('')} onHelp={() => setSheet('help')} t={t} />}
    </div>
  );
};
