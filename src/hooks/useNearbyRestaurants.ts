import { useEffect, useState } from 'react';
import { CustomerLocation, getRestaurants, resolvePostalLocation } from '../lib/api';
import { normalizePostalCode } from '../lib/postalCode';

export const CUSTOMER_POSTAL_STORAGE_KEY = 'boufet-customer-postal';
const CUSTOMER_LOCATION_STORAGE_KEY = 'boufet-customer-location';
const CUSTOMER_LOCATION_EVENT = 'boufet-customer-location-change';

type CustomerLocationState = {
  location: CustomerLocation | null;
  postalCode: string;
};

function readCustomerLocationState(): CustomerLocationState {
  let postalCode = '';
  let location: CustomerLocation | null = null;
  try {
    postalCode = sessionStorage.getItem(CUSTOMER_POSTAL_STORAGE_KEY) || '';
    const saved = sessionStorage.getItem(CUSTOMER_LOCATION_STORAGE_KEY);
    if (saved) {
      const candidate = JSON.parse(saved);
      if (
        (candidate.country === 'CA' || candidate.country === 'US')
        && typeof candidate.postalCode === 'string'
        && typeof candidate.displayName === 'string'
        && typeof candidate.locality === 'string'
        && typeof candidate.region === 'string'
        && Number.isFinite(candidate.latitude)
        && Number.isFinite(candidate.longitude)
      ) location = candidate as CustomerLocation;
    }
  } catch { /* Storage is optional. */ }
  return { location, postalCode };
}

export function saveCustomerLocation(location: CustomerLocation | null) {
  try {
    if (location) sessionStorage.setItem(CUSTOMER_LOCATION_STORAGE_KEY, JSON.stringify(location));
    else sessionStorage.removeItem(CUSTOMER_LOCATION_STORAGE_KEY);
  } catch { /* The event still updates this page when storage is unavailable. */ }
  window.dispatchEvent(new CustomEvent(CUSTOMER_LOCATION_EVENT, { detail: location }));
}

export function clearCustomerLocation() {
  try { sessionStorage.removeItem(CUSTOMER_POSTAL_STORAGE_KEY); } catch { /* Storage is optional. */ }
  saveCustomerLocation(null);
}

export function useCustomerLocation(): CustomerLocationState {
  const [state, setState] = useState<CustomerLocationState>(readCustomerLocationState);

  useEffect(() => {
    const handleChange = (event: Event) => {
      const next = readCustomerLocationState();
      const detail = (event as CustomEvent<CustomerLocation | null | undefined>).detail;
      if (detail !== undefined) next.location = detail;
      setState(next);
    };
    window.addEventListener(CUSTOMER_LOCATION_EVENT, handleChange);
    return () => window.removeEventListener(CUSTOMER_LOCATION_EVENT, handleChange);
  }, []);

  return state;
}

export function customerLocationLabel(location: CustomerLocation) {
  return [location.locality, location.region].filter(Boolean).join(', ') || location.displayName;
}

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
    try { sessionStorage.setItem(CUSTOMER_POSTAL_STORAGE_KEY, parsed.postalCode); } catch { /* Storage is optional. */ }
    saveCustomerLocation(null);
    setState({ status: 'loading', location: null, restaurants: [], error: '' });

    (async () => {
      try {
        const location = await resolvePostalLocation(parsed.postalCode, controller.signal);
        if (controller.signal.aborted) return;
        saveCustomerLocation(location);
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
