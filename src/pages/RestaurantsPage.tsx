import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Search, SlidersHorizontal, Star, Clock, MapPin, Bike, ChevronDown, X } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { categories } from '../data/restaurants';
import { MenuItem } from '../types';
import { normalizePostalCode } from '../lib/postalCode';
import { CUSTOMER_POSTAL_STORAGE_KEY, useNearbyRestaurants } from '../hooks/useNearbyRestaurants';

interface RestaurantsPageProps {
  onAddToCart: (item: MenuItem, restaurantId: string, restaurantName: string) => void;
}

type SortOption = 'recommended' | 'rating' | 'delivery_time' | 'distance';

export const RestaurantsPage = (_props: RestaurantsPageProps) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const routeLocation = useLocation();
  const [postalCode, setPostalCode] = useState(() => {
    const handoff = (routeLocation.state as { postalCode?: string } | null)?.postalCode;
    if (handoff) return handoff;
    try {
      const saved = sessionStorage.getItem(CUSTOMER_POSTAL_STORAGE_KEY);
      if (saved) return saved;
    } catch { /* Storage is optional. */ }
    return searchParams.get('postal') || '';
  });
  const [locationInput, setLocationInput] = useState(postalCode);
  const [locationInputError, setLocationInputError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const { status, location, restaurants, error: locationError } = useNearbyRestaurants(postalCode, retryKey);

  const [searchQuery, setSearchQuery] = useState(() => searchParams.get('search') || '');
  const [activeCategory, setActiveCategory] = useState('all');
  const [sortBy, setSortBy] = useState<SortOption>('recommended');
  const [showFilters, setShowFilters] = useState(false);
  const [priceFilter, setPriceFilter] = useState<string[]>([]);
  const [ratingFilter, setRatingFilter] = useState(0);
  const [deliveryFilter, setDeliveryFilter] = useState(false);

  useEffect(() => setLocationInput(postalCode), [postalCode]);
  useEffect(() => setSearchQuery(searchParams.get('search') || ''), [searchParams]);

  const updateSearch = (value: string) => {
    setSearchQuery(value);
    const next = new URLSearchParams(searchParams);
    if (value) next.set('search', value);
    else next.delete('search');
    setSearchParams(next, { replace: true });
  };

  const submitLocation = (event: FormEvent) => {
    event.preventDefault();
    const parsed = normalizePostalCode(locationInput);
    if (!parsed) {
      setLocationInputError('Enter a valid Canadian postal code or U.S. ZIP code.');
      return;
    }
    setLocationInputError('');
    if (parsed.postalCode === postalCode) {
      setRetryKey((key) => key + 1);
      return;
    }
    try { sessionStorage.setItem(CUSTOMER_POSTAL_STORAGE_KEY, parsed.postalCode); } catch { /* Storage is optional. */ }
    setPostalCode(parsed.postalCode);
  };

  const changeLocation = () => {
    setPostalCode('');
    setLocationInput('');
    setLocationInputError('');
    try { sessionStorage.removeItem(CUSTOMER_POSTAL_STORAGE_KEY); } catch { /* Storage is optional. */ }
  };

  const clearFilters = () => {
    updateSearch('');
    setActiveCategory('all');
    setPriceFilter([]);
    setRatingFilter(0);
    setDeliveryFilter(false);
  };

  const filtered = useMemo(() => {
    let result = [...restaurants];
    if (searchQuery) {
      const q = searchQuery.toLowerCase().trim();
      result = result.filter((restaurant) => {
        const nameMatch = restaurant.name?.toLowerCase().includes(q);
        const cuisineMatch = restaurant.cuisine?.toLowerCase().includes(q);
        const tagMatch = restaurant.tags?.some((tag: string) => tag?.toLowerCase().includes(q));
        const menuMatch = restaurant.menu?.some((item: any) =>
          item.name?.toLowerCase().includes(q) || item.description?.toLowerCase().includes(q)
        );
        return nameMatch || cuisineMatch || tagMatch || menuMatch;
      });
    }
    if (activeCategory !== 'all') {
      result = result.filter((restaurant) => restaurant.cuisine?.toLowerCase() === activeCategory.toLowerCase());
    }
    if (priceFilter.length > 0) {
      result = result.filter((restaurant) => priceFilter.includes(restaurant.priceRange || '$$'));
    }
    if (ratingFilter > 0) {
      result = result.filter((restaurant) => (restaurant.rating || 0) >= ratingFilter);
    }
    if (deliveryFilter) {
      result = result.filter((restaurant) => Number(restaurant.deliveryFee) === 0);
    }
    switch (sortBy) {
      case 'rating':
        result.sort((a, b) => (b.rating || 0) - (a.rating || 0));
        break;
      case 'delivery_time':
        result.sort((a, b) => (parseInt(a.deliveryTime, 10) || 45) - (parseInt(b.deliveryTime, 10) || 45));
        break;
      case 'distance':
        result.sort((a, b) => (a.distanceKm ?? Number.POSITIVE_INFINITY) - (b.distanceKm ?? Number.POSITIVE_INFINITY));
        break;
      default:
        break;
    }
    return result;
  }, [restaurants, searchQuery, activeCategory, sortBy, priceFilter, ratingFilter, deliveryFilter]);

  const togglePrice = (price: string) => {
    setPriceFilter((previous) => previous.includes(price) ? previous.filter((item) => item !== price) : [...previous, price]);
  };

  const distanceUnit = location?.country === 'US' ? 'mi' : 'km';
  const activeFilterCount = priceFilter.length + (ratingFilter > 0 ? 1 : 0) + (deliveryFilter ? 1 : 0);

  return (
    <main className="min-h-screen pt-24 pb-12 bg-background">
      <section className="border-b border-border bg-muted/30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <h1 className="text-3xl font-bold mb-2">Restaurants that deliver to you</h1>
          <p className="text-muted-foreground mb-5">Enter a Canadian postal code or U.S. ZIP code to see nearby restaurants.</p>
          <form onSubmit={submitLocation} noValidate className="flex flex-col sm:flex-row gap-3 max-w-2xl">
            <div className="relative flex-1">
              <label htmlFor="restaurant-postal-code" className="sr-only">Delivery postal code or ZIP code</label>
              <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
              <input
                id="restaurant-postal-code"
                type="text"
                autoComplete="postal-code"
                placeholder="e.g. V6B 3E9 or 89109"
                value={locationInput}
                onChange={(event) => { setLocationInput(event.target.value.toUpperCase()); setLocationInputError(''); }}
                aria-invalid={Boolean(locationInputError)}
                aria-describedby={locationInputError ? 'restaurant-location-input-error' : undefined}
                maxLength={10}
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-card border border-border focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground placeholder:text-muted-foreground"
              />
            </div>
            <button type="submit" className="px-6 py-3 bg-primary text-primary-foreground rounded-xl font-bold hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-primary/50 focus:ring-offset-2">
              {status === 'loading' ? 'Finding…' : postalCode ? 'Update location' : 'Find food'}
            </button>
            {postalCode && <button type="button" onClick={changeLocation} className="px-4 py-3 rounded-xl border border-border bg-card hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary/50">Clear</button>}
          </form>
          {locationInputError && <p id="restaurant-location-input-error" role="alert" className="mt-2 text-sm text-red-600">{locationInputError}</p>}
          {status === 'ready' && location && (
            <div className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-primary/10 border border-primary/20 rounded-lg text-sm text-primary font-medium">
              <MapPin className="w-4 h-4" />
              Delivering near {location.displayName}
              <span className="text-muted-foreground">· {location.country === 'US' ? '10 miles' : '10 km'}</span>
            </div>
          )}
        </div>
      </section>

      {status === 'ready' && restaurants.length > 0 && (
        <div className="sticky top-20 z-40 bg-background/95 backdrop-blur-md border-b border-border">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <label htmlFor="restaurant-search" className="sr-only">Search nearby restaurants</label>
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
                <input id="restaurant-search" type="text" placeholder="Search nearby restaurants, cuisines, dishes..." value={searchQuery} onChange={(event) => updateSearch(event.target.value)} className="w-full pl-10 pr-4 py-3 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground placeholder:text-muted-foreground" />
                {searchQuery && <button type="button" aria-label="Clear restaurant search" onClick={() => updateSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2"><X className="w-4 h-4 text-muted-foreground" /></button>}
              </div>
              <button type="button" onClick={() => setShowFilters(!showFilters)} className={`flex items-center gap-2 px-4 py-3 rounded-xl border transition-colors ${showFilters ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted border-border hover:bg-muted/80'}`}>
                <SlidersHorizontal className="w-4 h-4" /><span className="font-medium">Filters</span>
                {activeFilterCount > 0 && <span className="w-5 h-5 bg-primary-foreground text-primary text-xs font-bold rounded-full flex items-center justify-center">{activeFilterCount}</span>}
              </button>
              <div className="relative">
                <label htmlFor="restaurant-sort" className="sr-only">Sort restaurants</label>
                <select id="restaurant-sort" value={sortBy} onChange={(event) => setSortBy(event.target.value as SortOption)} className="appearance-none w-full sm:w-auto px-4 py-3 pr-10 rounded-xl bg-muted border border-border focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground font-medium cursor-pointer">
                  <option value="recommended">Recommended</option><option value="rating">Top Rated</option><option value="delivery_time">Fastest Delivery</option><option value="distance">Nearest</option>
                </select>
                <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
              </div>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-2 mt-4 hide-scrollbar">
              <button type="button" onClick={() => setActiveCategory('all')} className={`px-4 py-2 rounded-full text-sm font-medium whitespace-nowrap transition-colors ${activeCategory === 'all' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}>All</button>
              {categories.filter((category) => category.id !== 'all').map((category) => <button type="button" key={category.id} onClick={() => setActiveCategory(category.id === activeCategory ? 'all' : category.id)} className={`px-4 py-2 rounded-full text-sm font-medium whitespace-nowrap transition-colors ${activeCategory === category.id ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'}`}>{category.name}</button>)}
            </div>
            <AnimatePresence>
              {showFilters && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                  <div className="pt-4 pb-2 border-t border-border mt-4 grid grid-cols-1 sm:grid-cols-3 gap-6">
                    <div><p className="text-sm font-semibold mb-2">Price Range</p><div className="flex gap-2">{['$', '$$', '$$$', '$$$$'].map((price) => <button type="button" key={price} onClick={() => togglePrice(price)} className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${priceFilter.includes(price) ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted border-border hover:bg-muted/80'}`}>{price}</button>)}</div></div>
                    <div><p className="text-sm font-semibold mb-2">Minimum Rating</p><div className="flex gap-2">{[4.0, 4.5].map((rating) => <button type="button" key={rating} onClick={() => setRatingFilter(ratingFilter === rating ? 0 : rating)} className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors flex items-center gap-1 ${ratingFilter === rating ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted border-border hover:bg-muted/80'}`}><Star className="w-3 h-3 fill-current" /> {rating}+</button>)}</div></div>
                    <div><p className="text-sm font-semibold mb-2">Delivery</p><button type="button" onClick={() => setDeliveryFilter(!deliveryFilter)} className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors flex items-center gap-1 ${deliveryFilter ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted border-border hover:bg-muted/80'}`}><Bike className="w-3 h-3" /> Free Delivery</button></div>
                  </div>
                  <button type="button" onClick={clearFilters} className="text-sm text-primary font-medium hover:underline mt-2">Clear all filters</button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      )}

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {status === 'idle' && (
          <div className="text-center py-20 bg-card border border-border rounded-2xl">
            <MapPin className="w-12 h-12 text-primary mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">Where should we deliver?</h2>
            <p className="text-muted-foreground">Restaurants will appear after you enter and verify your location.</p>
          </div>
        )}
        {status === 'loading' && <div role="status" aria-live="polite" className="text-center py-20 text-muted-foreground">Verifying {postalCode} and finding nearby restaurants…</div>}
        {status === 'error' && (
          <div role="alert" className="max-w-xl mx-auto text-center py-16 px-6 bg-card border border-border rounded-2xl">
            <MapPin className="w-10 h-10 text-muted-foreground mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">We could not load this location</h2>
            <p className="text-muted-foreground mb-5">{locationError}</p>
            <button type="button" onClick={() => setRetryKey((key) => key + 1)} className="px-5 py-2.5 bg-primary text-primary-foreground rounded-xl font-medium">Try again</button>
          </div>
        )}
        {status === 'ready' && (
          <>
            <p className="text-sm text-muted-foreground mb-6">{filtered.length} {filtered.length === 1 ? 'restaurant' : 'restaurants'} found near {location?.postalCode}</p>
            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
              {filtered.map((restaurant) => {
                const distance = location?.country === 'US' ? restaurant.distanceMiles : restaurant.distanceKm;
                return (
                  <Link key={restaurant.id} to={`/restaurant/${restaurant.id}`} className="group bg-card rounded-2xl overflow-hidden border border-border hover:border-primary/30 hover:shadow-lg transition-all duration-300">
                    <div className="relative h-48 overflow-hidden">
                      <img src={restaurant.image} alt={restaurant.name} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
                      <div className="absolute bottom-3 left-3 right-3 flex items-end justify-between">
                        <div><span className="inline-block px-2 py-1 bg-primary text-primary-foreground text-xs font-bold rounded-lg mb-1">{restaurant.cuisine}</span><h3 className="text-white font-bold text-lg">{restaurant.name}</h3></div>
                        <div className="flex items-center gap-1 bg-white/90 backdrop-blur-sm px-2 py-1 rounded-lg"><Star className="w-3.5 h-3.5 text-yellow-500 fill-yellow-500" /><span className="text-sm font-bold text-foreground">{restaurant.rating}</span></div>
                      </div>
                    </div>
                    <div className="p-4">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground mb-3">
                        <span className="flex items-center gap-1"><Clock className="w-4 h-4" /> {restaurant.deliveryTime}</span>
                        <span className="flex items-center gap-1"><MapPin className="w-4 h-4" /> {Number.isFinite(distance) ? `${Number(distance).toFixed(1)} ${distanceUnit}` : 'Distance unavailable'}</span>
                        <span className="flex items-center gap-1"><Bike className="w-4 h-4" /> {Number(restaurant.deliveryFee) === 0 ? 'Free delivery' : `$${Number(restaurant.deliveryFee).toFixed(2)} delivery`}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {(restaurant.tags as string[] | undefined)?.slice(0, 3).map((tag, index) => <span key={index} className="px-2 py-1 bg-muted text-muted-foreground text-xs rounded-md">{tag}</span>)}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
            {restaurants.length === 0 && (
              <div className="text-center py-16 bg-card border border-border rounded-2xl">
                <MapPin className="w-12 h-12 text-muted-foreground mx-auto mb-4" />
                <h2 className="text-xl font-bold mb-2">No restaurants deliver here yet</h2>
                <p className="text-muted-foreground">We found {location?.postalCode}, but no open restaurants are within {location?.country === 'US' ? '10 miles' : '10 km'}.</p>
              </div>
            )}
            {restaurants.length > 0 && filtered.length === 0 && (
              <div className="text-center py-16"><Search className="w-12 h-12 text-muted-foreground mx-auto mb-4" /><h2 className="text-xl font-bold mb-2">No nearby restaurants match</h2><p className="text-muted-foreground">Try adjusting your search or filters.</p><button type="button" onClick={clearFilters} className="mt-4 px-4 py-2 bg-primary text-primary-foreground rounded-xl font-medium">Clear all</button></div>
            )}
          </>
        )}
      </div>
    </main>
  );
};
