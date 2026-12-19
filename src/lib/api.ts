import { normalizePostalCode } from './postalCode';

const API_URL = (import.meta as any).env.VITE_API_URL || 'https://api.boufet.com';
const GOOGLE_MAPS_API_KEY = (import.meta as any).env.VITE_GOOGLE_MAPS_API_KEY || '';

export interface CustomerLocation {
  postalCode: string;
  country: 'CA' | 'US';
  latitude: number;
  longitude: number;
  displayName: string;
  locationType: string;
  locality: string;
  region: string;
}

export interface NearbyRestaurantSearch {
  latitude: number;
  longitude: number;
  radiusKm: number;
}

export class ApiRequestError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

let googleMapsPromise: Promise<void> | null = null;
const locationCache = new Map<string, CustomerLocation>();

function loadGoogleMaps(): Promise<void> {
  const browser = window as any;
  if (browser.google?.maps?.Geocoder) return Promise.resolve();
  if (googleMapsPromise) return googleMapsPromise;
  if (!GOOGLE_MAPS_API_KEY) {
    return Promise.reject(new ApiRequestError('Location search is not configured yet. Please try again later.', 503, 'LOCATION_SERVICE_UNAVAILABLE'));
  }

  googleMapsPromise = new Promise<void>((resolve, reject) => {
    const callbackName = `__boufetMapsReady${Date.now()}`;
    const script = document.createElement('script');
    const timeout = window.setTimeout(() => finish(new ApiRequestError('Location search timed out. Please try again.', 0, 'LOCATION_LOOKUP_FAILED')), 10000);

    const finish = (error?: Error) => {
      window.clearTimeout(timeout);
      delete browser[callbackName];
      script.remove();
      if (error) {
        googleMapsPromise = null;
        reject(error);
      } else {
        resolve();
      }
    };

    browser[callbackName] = () => finish();
    script.onerror = () => finish(new ApiRequestError('We could not load location search. Please try again.', 0, 'LOCATION_LOOKUP_FAILED'));
    const params = new URLSearchParams({ key: GOOGLE_MAPS_API_KEY, v: 'weekly', callback: callbackName, loading: 'async' });
    script.src = `https://maps.googleapis.com/maps/api/js?${params}`;
    script.async = true;
    document.head.appendChild(script);
  });
  return googleMapsPromise;
}

function distanceKm(latitude1: number, longitude1: number, latitude2: number, longitude2: number) {
  const radians = (value: number) => value * Math.PI / 180;
  const deltaLatitude = radians(latitude2 - latitude1);
  const deltaLongitude = radians(longitude2 - longitude1);
  const a = Math.sin(deltaLatitude / 2) ** 2
    + Math.cos(radians(latitude1)) * Math.cos(radians(latitude2)) * Math.sin(deltaLongitude / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function resolvePostalLocation(postalCode: string, signal?: AbortSignal): Promise<CustomerLocation> {
  const parsed = normalizePostalCode(postalCode);
  if (!parsed) throw new ApiRequestError('Enter a valid Canadian postal code or U.S. ZIP code.', 400, 'INVALID_POSTAL_CODE');
  const cacheKey = `${parsed.country}:${parsed.postalCode}`;
  const cached = locationCache.get(cacheKey);
  if (cached) return cached;

  // No Google Maps key: use Boufet's own free lookup (postal-code area centre, accurate to a neighbourhood).
  if (!GOOGLE_MAPS_API_KEY) {
    const res = await fetch(`${API_URL}/api/geo/postal?code=${encodeURIComponent(parsed.postalCode)}`, { signal }).catch((e) => {
      if (e?.name === 'AbortError') throw e;
      throw new ApiRequestError('We could not reach location search. Check your connection and try again.', 0, 'LOCATION_LOOKUP_FAILED');
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiRequestError(data.error || 'Location search is temporarily unavailable. Please try again.', res.status, data.code || 'LOCATION_LOOKUP_FAILED');
    const found: CustomerLocation = {
      postalCode: parsed.postalCode,
      country: parsed.country,
      latitude: Number(data.latitude),
      longitude: Number(data.longitude),
      displayName: data.displayName || parsed.postalCode,
      locationType: 'APPROXIMATE',
      locality: data.locality || '',
      region: data.region || '',
    };
    if (!Number.isFinite(found.latitude) || !Number.isFinite(found.longitude)) throw new ApiRequestError('We could not find that postal code or ZIP code.', 404, 'LOCATION_NOT_FOUND');
    locationCache.set(cacheKey, found);
    return found;
  }

  await loadGoogleMaps();
  const browser = window as any;
  const geocoder = new browser.google.maps.Geocoder();
  const location = await new Promise<CustomerLocation>((resolve, reject) => {
    geocoder.geocode(
      { address: parsed.postalCode, componentRestrictions: { country: parsed.country } },
      (results: any[], status: string) => {
        if (status === 'ZERO_RESULTS') {
          reject(new ApiRequestError('We could not find that postal code or ZIP code.', 404, 'LOCATION_NOT_FOUND'));
          return;
        }
        if (status !== 'OK' || !Array.isArray(results)) {
          reject(new ApiRequestError('Location search is temporarily unavailable. Please try again.', 502, 'LOCATION_LOOKUP_FAILED'));
          return;
        }
        const result = results.find((candidate) => candidate.address_components?.some(
          (component: any) => component.types?.includes('country') && component.short_name === parsed.country,
        ));
        const latitude = Number(result?.geometry?.location?.lat());
        const longitude = Number(result?.geometry?.location?.lng());
        if (!result || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          reject(new ApiRequestError('We could not find that postal code or ZIP code.', 404, 'LOCATION_NOT_FOUND'));
          return;
        }
        const locality = ['locality', 'postal_town', 'sublocality_level_1', 'sublocality', 'administrative_area_level_2']
          .map((type) => result.address_components?.find((component: any) => component.types?.includes(type)))
          .find(Boolean);
        const region = result.address_components?.find(
          (component: any) => component.types?.includes('administrative_area_level_1'),
        );
        resolve({
          postalCode: parsed.postalCode,
          country: parsed.country,
          latitude,
          longitude,
          displayName: result.formatted_address || parsed.postalCode,
          locationType: result.geometry?.location_type || 'APPROXIMATE',
          locality: locality?.long_name || '',
          region: region?.short_name || '',
        });
      },
    );
  });
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  locationCache.set(cacheKey, location);
  return location;
}

export async function getRestaurants(search?: NearbyRestaurantSearch, signal?: AbortSignal) {
  try {
    const params = search ? new URLSearchParams({
      lat: String(search.latitude),
      lng: String(search.longitude),
      radius: String(search.radiusKm),
    }) : null;
    const res = await fetch(`${API_URL}/api/restaurants${params ? `?${params}` : ''}`, { signal });
    if (!res.ok) throw new Error('Failed to fetch');
    const data = await res.json();
    // Normalize API response to match frontend Restaurant type.
    const restaurants = data.map((restaurant: any) => {
      const latitude = Number(restaurant.lat);
      const longitude = Number(restaurant.lng);
      const calculatedDistance = search && restaurant.lat != null && restaurant.lng != null && Number.isFinite(latitude) && Number.isFinite(longitude)
        ? distanceKm(search.latitude, search.longitude, latitude, longitude)
        : null;
      return {
        ...restaurant,
        description: restaurant.description || 'Fresh, local cuisine delivered to your door',
        rating: Number(restaurant.rating) || 4.5,
        reviewCount: restaurant.review_count || 0,
        deliveryTime: restaurant.delivery_time || '25-35 min',
        deliveryFee: restaurant.delivery_fee ?? 2.99,
        minOrder: restaurant.min_order || 15.00,
        image: restaurant.image_url || 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=800&auto=format&fit=crop',
        featured: restaurant.is_featured || false,
        open: restaurant.is_open,
        menu: restaurant.menu || [],
        slug: restaurant.slug || restaurant.id,
        distanceKm: calculatedDistance,
        distanceMiles: calculatedDistance == null ? null : calculatedDistance / 1.609344,
      };
    });
    if (search) restaurants.sort((a: any, b: any) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
    return restaurants;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return null;
  }
}

export async function getMenu(restaurantId: string) {
  try {
    const res = await fetch(`${API_URL}/api/restaurants/${restaurantId}/menu`);
    if (!res.ok) throw new Error('Failed to fetch menu');
    const data = await res.json();
    return data.map((item: any) => ({
      ...item,
      price: parseFloat(item.price),
      popular: item.is_popular,
    }));
  } catch {
    return null;
  }
}
