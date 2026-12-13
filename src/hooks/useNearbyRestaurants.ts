import { useEffect, useState } from 'react';
import { CustomerLocation, getRestaurants, resolvePostalLocation } from '../lib/api';
import { normalizePostalCode } from '../lib/postalCode';

export const CUSTOMER_POSTAL_STORAGE_KEY = 'boufet-customer-postal';

type NearbyState = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  location: CustomerLocation | null;
  restaurants: any[];
  error: string;
};

const idleState: NearbyState = { status: 'idle', location: null, restaurants: [], error: '' };

export function useNearbyRestaurants(postalCode: string, retryKey = 0) {
  const [state, setState] = useState<NearbyState>(idleState);

  useEffect(() => {
    if (!postalCode) {
      setState(idleState);
      return;
    }

    const parsed = normalizePostalCode(postalCode);
    if (!parsed) {
      setState({
        status: 'error',
        location: null,
        restaurants: [],
        error: 'Enter a valid Canadian postal code or U.S. ZIP code.',
      });
      return;
    }

    const controller = new AbortController();
    setState({ status: 'loading', location: null, restaurants: [], error: '' });

    (async () => {
      try {
        const location = await resolvePostalLocation(parsed.postalCode, controller.signal);
        const radiusKm = location.country === 'US' ? 16.09344 : 10;
        const restaurants = await getRestaurants(
          { latitude: location.latitude, longitude: location.longitude, radiusKm },
          controller.signal,
        );
        if (!restaurants) throw new Error('Restaurants are temporarily unavailable. Please try again.');
        try { sessionStorage.setItem(CUSTOMER_POSTAL_STORAGE_KEY, location.postalCode); } catch { /* Storage is optional. */ }
        if (!controller.signal.aborted) setState({ status: 'ready', location, restaurants, error: '' });
      } catch (error) {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          location: null,
          restaurants: [],
          error: error instanceof Error ? error.message : 'Location search failed. Please try again.',
        });
      }
    })();

    return () => controller.abort();
  }, [postalCode, retryKey]);

  return state;
}
