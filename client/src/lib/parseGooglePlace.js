const componentLongName = (components = [], ...types) =>
  components.find((component) => types.some((type) => component.types?.includes(type)))
    ?.long_name || '';

/** UK-only Places lookup (ISO country is `gb`). */
export const GOOGLE_ADDRESS_AUTOCOMPLETE_OPTIONS = {
  fields: ['address_components', 'formatted_address', 'geometry', 'name', 'place_id'],
  componentRestrictions: { country: 'gb' },
  types: ['address'],
};

export function parseGooglePlace(place) {
  if (!place?.geometry?.location) return null;

  const components = place.address_components || [];
  const streetNumber = componentLongName(components, 'street_number');
  const route = componentLongName(components, 'route');
  const premise = componentLongName(components, 'premise', 'subpremise');
  const neighborhood = componentLongName(
    components,
    'neighborhood',
    'sublocality_level_1',
    'sublocality_level_2',
    'sublocality',
    'colloquial_area',
  );
  const city = componentLongName(
    components,
    'postal_town',
    'locality',
    'administrative_area_level_2',
    'sublocality_level_1',
    'sublocality',
  );
  const county = componentLongName(components, 'administrative_area_level_2');
  const postalCode = componentLongName(components, 'postal_code', 'postal_code_prefix');
  const country = componentLongName(components, 'country');

  const streetFromParts = [streetNumber, route].filter(Boolean).join(' ').trim();
  const street = streetFromParts
    || [premise, neighborhood].filter(Boolean).join(', ')
    || place.name
    || place.formatted_address
    || '';

  const lat = typeof place.geometry.location.lat === 'function'
    ? place.geometry.location.lat()
    : Number(place.geometry.location.lat);
  const lng = typeof place.geometry.location.lng === 'function'
    ? place.geometry.location.lng()
    : Number(place.geometry.location.lng);

  return {
    lat,
    lng,
    address: place.formatted_address || street,
    street,
    city: city || '',
    county: county || '',
    postalCode: postalCode || '',
    country: country || '',
  };
}
