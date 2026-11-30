export function cleanPersonNameToken(val: string): string {
  return (val || '')
    .toLowerCase()
    .replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

const BLOCKED_DOMAINS = [
  'instagram.com',
  'facebook.com',
  'twitter.com',
  'x.com',
  'linkedin.com',
  'ashbyhq.com',
  'greenhouse.io',
  'lever.co',
  'workday.com',
  'breezy.hr',
  'smartrecruiters.com',
  'workable.com',
  'recruitee.com',
  'applytojob.com'
];

export function cleanCorporateDomain(rawDomain: string, blockSocialAndAts = false): string {
  if (!rawDomain) return '';
  const cleaned = rawDomain
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .split('?')[0]
    .trim();

  if (!cleaned || !cleaned.includes('.')) return '';
  if (blockSocialAndAts && BLOCKED_DOMAINS.some((b) => cleaned.includes(b))) {
    return '';
  }
  return cleaned;
}

/**
 * Generates up to 15 standard corporate email permutation patterns ordered by prevalence.
 */
export function generateEmailPermutations(
  firstName: string,
  lastName: string,
  domain: string
): string[] {
  const first = cleanPersonNameToken(firstName);
  const last = cleanPersonNameToken(lastName);
  const dom = cleanCorporateDomain(domain);

  if (!dom) return [];
  if (!first && !last) return [];

  const f = first.charAt(0);
  const l = last.charAt(0);
  const permutations: string[] = [];

  if (first && last) {
    permutations.push(
      `${first}@${dom}`,
      `${first}.${last}@${dom}`,
      `${f}.${last}@${dom}`,
      `${f}${last}@${dom}`,
      `${first}${last}@${dom}`,
      `${first}_${last}@${dom}`,
      `${last}.${first}@${dom}`,
      `${last}${f}@${dom}`,
      `${last}.${f}@${dom}`,
      `${first}-${last}@${dom}`,
      `${f}_${last}@${dom}`,
      `${last}_${first}@${dom}`,
      `${last}@${dom}`,
      `${first}${l}@${dom}`,
      `${first}.${l}@${dom}`
    );
  } else if (first) {
    permutations.push(`${first}@${dom}`, `${first}1@${dom}`, `contact@${dom}`, `info@${dom}`);
  } else if (last) {
    permutations.push(`${last}@${dom}`, `contact@${dom}`, `info@${dom}`);
  }

  return Array.from(new Set(permutations.filter(Boolean)));
}
