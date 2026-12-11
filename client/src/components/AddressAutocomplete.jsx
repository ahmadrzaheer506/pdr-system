import React, { useEffect, useRef, useState } from 'react';
import { Autocomplete } from '@react-google-maps/api';
import { useGoogleMaps } from '../lib/googleMaps.jsx';
import {
  GOOGLE_ADDRESS_AUTOCOMPLETE_OPTIONS,
  parseGooglePlace,
} from '../lib/parseGooglePlace.js';

/**
 * UK address field with Google Places suggestions when Maps is loaded.
 * Typing still works without a key so tests and offline use stay the same.
 */
export default function AddressAutocomplete({
  id,
  value = '',
  onChange,
  onPlace,
  disabled = false,
  required = false,
  className = 'input',
  placeholder = 'Search a UK address…',
  'aria-label': ariaLabel,
}) {
  const { isLoaded } = useGoogleMaps();
  const autocompleteRef = useRef(null);
  const [inputValue, setInputValue] = useState(value || '');

  useEffect(() => {
    setInputValue(value || '');
  }, [value]);

  const applyInput = (next) => {
    setInputValue(next);
    onChange?.(next);
  };

  const onPlaceChanged = () => {
    const autocomplete = autocompleteRef.current;
    if (!autocomplete) return;
    const parsed = parseGooglePlace(autocomplete.getPlace());
    if (!parsed) return;
    setInputValue(parsed.address);
    onChange?.(parsed.address);
    onPlace?.(parsed);
  };

  const input = (
    <input
      id={id}
      className={className}
      value={inputValue}
      onChange={(e) => applyInput(e.target.value)}
      disabled={disabled}
      required={required}
      placeholder={placeholder}
      aria-label={ariaLabel}
      autoComplete="off"
      maxLength={300}
    />
  );

  if (!isLoaded || disabled) return input;

  return (
    <Autocomplete
      onLoad={(autocomplete) => { autocompleteRef.current = autocomplete; }}
      onPlaceChanged={onPlaceChanged}
      options={GOOGLE_ADDRESS_AUTOCOMPLETE_OPTIONS}
    >
      {input}
    </Autocomplete>
  );
}
