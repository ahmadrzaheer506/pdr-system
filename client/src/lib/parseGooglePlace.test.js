import { describe, it, expect } from 'vitest';
import { GOOGLE_ADDRESS_AUTOCOMPLETE_OPTIONS, parseGooglePlace } from './parseGooglePlace';

describe('parseGooglePlace', () => {
  it('restricts suggestions to Great Britain', () => {
    expect(GOOGLE_ADDRESS_AUTOCOMPLETE_OPTIONS.componentRestrictions).toEqual({ country: 'gb' });
  });

  it('reads a UK street address', () => {
    const place = {
      formatted_address: '14 Elm Grove, Reading RG1 5AB, UK',
      name: '14 Elm Grove',
      geometry: { location: { lat: () => 51.4543, lng: () => -0.9781 } },
      address_components: [
        { long_name: '14', types: ['street_number'] },
        { long_name: 'Elm Grove', types: ['route'] },
        { long_name: 'Reading', types: ['postal_town'] },
        { long_name: 'RG1 5AB', types: ['postal_code'] },
        { long_name: 'United Kingdom', types: ['country'] },
      ],
    };
    expect(parseGooglePlace(place)).toEqual({
      lat: 51.4543,
      lng: -0.9781,
      address: '14 Elm Grove, Reading RG1 5AB, UK',
      street: '14 Elm Grove',
      city: 'Reading',
      county: '',
      postalCode: 'RG1 5AB',
      country: 'United Kingdom',
    });
  });

  it('returns null when Google has no geometry', () => {
    expect(parseGooglePlace({ formatted_address: 'Somewhere' })).toBeNull();
  });
});
