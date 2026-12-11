import React, { createContext, useContext, useEffect, useState } from 'react';
import { useJsApiLoader } from '@react-google-maps/api';
import { api } from './api';
import { useAuth } from './auth.jsx';

const LIBRARIES = ['places'];
const GoogleMapsContext = createContext({ isLoaded: false, loadError: null });

function envMapsKey() {
  return String(import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
}

function MapsLoader({ apiKey, children }) {
  const { isLoaded, loadError } = useJsApiLoader({
    id: 'google-map-script',
    googleMapsApiKey: apiKey,
    libraries: LIBRARIES,
    language: 'en',
    region: 'GB',
  });
  return (
    <GoogleMapsContext.Provider value={{ isLoaded: isLoaded && !loadError, loadError: loadError || null }}>
      {children}
    </GoogleMapsContext.Provider>
  );
}

/**
 * Loads Google Places once for the office app. With no key the address fields
 * stay ordinary inputs.
 */
export function GoogleMapsProvider({ children }) {
  const { user } = useAuth();
  const [apiKey, setApiKey] = useState(envMapsKey);

  useEffect(() => {
    if (apiKey || !user) return undefined;
    let cancelled = false;
    api.get('/settings')
      .then((data) => {
        const key = String(data?.google_maps_api_key || '').trim();
        if (!cancelled && key) setApiKey(key);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [apiKey, user]);

  if (!apiKey) {
    return (
      <GoogleMapsContext.Provider value={{ isLoaded: false, loadError: null }}>
        {children}
      </GoogleMapsContext.Provider>
    );
  }
  return <MapsLoader apiKey={apiKey}>{children}</MapsLoader>;
}

export function useGoogleMaps() {
  return useContext(GoogleMapsContext);
}
