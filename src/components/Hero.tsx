import { motion } from 'framer-motion';
import { ArrowRight, MapPin, ChevronDown } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { FormEvent, useState } from 'react';
import { useCity } from '../hooks/useCity';
import { normalizePostalCode } from '../lib/postalCode';
import { CUSTOMER_POSTAL_STORAGE_KEY, clearCustomerLocation, customerLocationLabel, useCustomerLocation } from '../hooks/useNearbyRestaurants';

export const Hero = () => {
  const { city, setCity, cities } = useCity();
  const [showCityMenu, setShowCityMenu] = useState(false);
  const [postalCode, setPostalCode] = useState("");
  const [locationError, setLocationError] = useState("");
  const navigate = useNavigate();
  // Same place the header shows: the customer's own postal code wins over the default city.
  const { location: customerLocation, postalCode: customerPostalCode } = useCustomerLocation();
  const chosenPlace = customerLocation ? customerLocationLabel(customerLocation) : customerPostalCode;

  const findRestaurants = (event: FormEvent) => {
    event.preventDefault();
    const parsed = normalizePostalCode(postalCode);
    if (!parsed) {
      setLocationError('Enter a valid Canadian postal code or U.S. ZIP code.');
      return;
    }
    setLocationError('');
    try { sessionStorage.setItem(CUSTOMER_POSTAL_STORAGE_KEY, parsed.postalCode); } catch { /* Storage is optional for this navigation. */ }
    navigate('/restaurants', { state: { postalCode: parsed.postalCode } });
  };

  return (
    <section className="relative pt-32 pb-20 overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-background to-background" />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative">
        <div className="grid lg:grid-cols-2 gap-12 items-center">
          <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
          >
            <div className="relative mb-6">
              <button
                onClick={() => setShowCityMenu(!showCityMenu)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary/10 text-primary text-sm font-medium hover:bg-primary/20 transition-colors"
              >
                <MapPin className="w-4 h-4" />
                {chosenPlace ? `Delivering near ${chosenPlace}` : `${city.name} — ${city.neighborhoods}`}
                <ChevronDown className={`w-3 h-3 transition-transform ${showCityMenu ? 'rotate-180' : ''}`} />
              </button>

              {showCityMenu && (
                <div className="absolute top-full left-0 mt-2 bg-card rounded-xl border border-border shadow-xl p-2 z-50 min-w-[220px]">
                  {chosenPlace && (
                    <button
                      onClick={() => { clearCustomerLocation(); setShowCityMenu(false); document.getElementById('hero-postal-code')?.focus(); }}
                      className="w-full text-left px-3 py-2.5 rounded-lg text-sm text-primary font-medium hover:bg-muted"
                    >
                      Use a different postal code
                    </button>
                  )}
                  {cities.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => { setCity(c); clearCustomerLocation(); setShowCityMenu(false); }}
                      className={`w-full text-left px-3 py-2.5 rounded-lg text-sm transition-colors ${city.id === c.id ? 'bg-primary/10 text-primary font-medium' : 'text-muted-foreground hover:bg-muted'}`}
                    >
                      <p className="font-medium">{c.name}</p>
                      <p className="text-xs opacity-70">{c.neighborhoods}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <h1 className="text-5xl md:text-6xl lg:text-7xl font-bold leading-tight mb-6">
              Food worth ordering.{' '}
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-teal-600 to-teal-400">
                Delivery worth trusting.
              </span>
            </h1>
            <p className="text-lg text-muted-foreground mb-8 max-w-lg">
              Order food delivery from local restaurants in {city.name}. Fresh, fast, and fair — we take less so they keep more.
            </p>
            <form id="location-search" onSubmit={findRestaurants} className="mb-6" noValidate>
              <label htmlFor="hero-postal-code" className="sr-only">Canadian postal code or U.S. ZIP code</label>
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1 max-w-md">
                  <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
                  <input
                    id="hero-postal-code"
                    type="text"
                    placeholder="Postal code or ZIP code"
                    autoComplete="postal-code"
                    value={postalCode}
                    onChange={(e) => { setPostalCode(e.target.value.toUpperCase()); setLocationError(''); }}
                    aria-invalid={Boolean(locationError)}
                    aria-describedby={locationError ? 'hero-location-error' : undefined}
                    className="w-full pl-10 pr-4 py-3.5 rounded-xl bg-card border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 text-base"
                    maxLength={10}
                  />
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-2 px-8 py-3.5 bg-primary text-primary-foreground rounded-xl font-bold text-base hover:bg-primary/90 transition-colors shadow-lg shadow-primary/25 whitespace-nowrap focus:outline-none focus:ring-2 focus:ring-primary/50 focus:ring-offset-2"
                >
                  Find Restaurants
                  <ArrowRight className="w-5 h-5" />
                </button>
              </div>
              {locationError && <p id="hero-location-error" role="alert" className="mt-2 text-sm text-red-600">{locationError}</p>}
              <p className="mt-2 text-xs text-muted-foreground">We use your code to find restaurants delivering to your area.</p>
            </form>
            <div className="flex gap-8 mt-12">
              <div>
                <p className="text-3xl font-bold">5</p>
                <p className="text-sm text-muted-foreground">Founding Partners</p>
              </div>
              <div className="w-px bg-border" />
              <div>
                <p className="text-3xl font-bold">20%</p>
                <p className="text-sm text-muted-foreground">Fair Commission</p>
              </div>
              <div className="w-px bg-border" />
              <div>
                <p className="text-3xl font-bold">2</p>
                <p className="text-sm text-muted-foreground">Cities</p>
              </div>
            </div>
          </motion.div>
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.6, delay: 0.2 }}
            className="relative"
          >
            <div className="relative rounded-3xl overflow-hidden shadow-2xl">
              <img
                src="https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=800&q=80"
                alt="Selection of freshly prepared restaurant dishes"
                width="800"
                height="533"
                loading="eager"
                fetchPriority="high"
                className="w-full h-auto"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/40 via-transparent to-transparent" />
              <div className="absolute bottom-4 left-4 right-4">
                <div className="bg-white/90 backdrop-blur-sm rounded-xl p-3 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                    <span className="text-primary font-bold text-xs">NEW</span>
                  </div>
                  <div>
                    <p className="font-semibold text-sm">Now Delivering</p>
                    <p className="text-xs text-muted-foreground">{city.name} — {city.neighborhoods}</p>
                  </div>
                </div>
              </div>
            </div>
            <motion.div
              animate={{ y: [0, -10, 0] }}
              transition={{ duration: 3, repeat: Infinity }}
              className="absolute -bottom-6 -left-6 bg-card rounded-xl p-4 shadow-lg border border-border"
            >
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-green-500/10 flex items-center justify-center">
                  <span className="text-green-600 text-lg">🚀</span>
                </div>
                <div>
                  <p className="font-semibold text-sm">Fast Delivery</p>
                  <p className="text-xs text-muted-foreground">25–35 min</p>
                </div>
              </div>
            </motion.div>
          </motion.div>
        </div>
      </div>
    </section>
  );
};
