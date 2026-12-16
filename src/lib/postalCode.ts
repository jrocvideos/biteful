export type PostalCountry = 'CA' | 'US';

const CA_POSTAL_PATTERN = /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTVWXYZ]\d[ABCEGHJ-NPRSTVWXYZ]\d$/;
const US_ZIP_PATTERN = /^(\d{5})(?:-?(\d{4}))?$/;

export function normalizePostalCode(value: string): { country: PostalCountry; postalCode: string } | null {
  const raw = value.trim().toUpperCase();
  const compact = raw.replace(/\s+/g, '');
  if (CA_POSTAL_PATTERN.test(compact)) {
    return { country: 'CA', postalCode: `${compact.slice(0, 3)} ${compact.slice(3)}` };
  }

  const zip = raw.match(US_ZIP_PATTERN);
  if (zip) {
    return { country: 'US', postalCode: zip[2] ? `${zip[1]}-${zip[2]}` : zip[1] };
  }
  return null;
}
