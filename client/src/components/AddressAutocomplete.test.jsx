import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AddressAutocomplete from './AddressAutocomplete.jsx';

vi.mock('../lib/googleMaps.jsx', () => ({
  useGoogleMaps: () => ({ isLoaded: false, loadError: null }),
}));

describe('AddressAutocomplete', () => {
  it('stays a normal UK address input when Maps is not loaded', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <AddressAutocomplete
        id="site-address"
        aria-label="New site address"
        value=""
        onChange={onChange}
      />,
    );
    const field = screen.getByLabelText(/new site address/i);
    expect(field).toHaveAttribute('placeholder', 'Search a UK address…');
    await user.type(field, '14 Elm Grove');
    expect(onChange).toHaveBeenLastCalledWith('14 Elm Grove');
  });
});
