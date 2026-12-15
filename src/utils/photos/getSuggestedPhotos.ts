import { PhotoIdType, getAllPhotographyPhotoIDs } from "../cdn/cdnAssets";

const gcd = (a: number, b: number): number => {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const temp = y;
    y = x % y;
    x = temp;
  }
  return x;
};

const hashString = (input: string): number => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

/**
 * Get `n` suggested photos based on the supplied photo ID. The suggestions are chosen
 * pseudo-randomly, deterministically based on the ID given, without duplicates or
 * returning the supplied photo itself.
 *
 * This should only be used on the server because it loads the photo DB.
 */
export const getSuggestedPhotos = (
  photoID: PhotoIdType,
  n: number,
): PhotoIdType[] => {
  const allPhotos = getAllPhotographyPhotoIDs();
  const total = allPhotos.length;
  if (total === 0 || !Number.isFinite(n) || n <= 0) {
    return [];
  }

  const photoIdx = allPhotos.indexOf(photoID);
  const maxSuggestions = photoIdx === -1 ? total : total - 1;
  const targetCount = Math.min(Math.floor(n), maxSuggestions);
  if (targetCount <= 0) {
    return [];
  }

  if (total === 1) {
    return [allPhotos[0]];
  }

  const seed = hashString(photoID);
  let idx = seed % total;

  // Choose a stride coprime to `total` so `(idx + step * stride) % total` visits
  // every index in `0..total-1` exactly once in O(n) time without duplicates.
  let stride =
    ((Math.floor(total * 0.61803398875) + (seed % total)) % (total - 1)) + 1;
  while (gcd(stride, total) !== 1) {
    stride = (stride % (total - 1)) + 1;
  }

  const suggestions: PhotoIdType[] = [];
  for (let step = 0; step < total && suggestions.length < targetCount; step++) {
    if (idx !== photoIdx) {
      suggestions.push(allPhotos[idx]);
    }
    idx = (idx + stride) % total;
  }

  return suggestions;
};
