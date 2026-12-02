// Default capture settings, edited on the settings page. Quick Capture uses these
// as-is; the popup / options panel starts from them.
// videoScale 'auto' = the largest size that still looks decent under the size limit.
// toPhotos: add every download to Photos, then move the file to the Trash (needs photos-helper/).
export const DEFAULTS = { scale: 1.5, compression: 100, colors: 256, videoScale: 'auto', videoLimitMB: 6, toPhotos: true };
export const SCALES = [0.5, 0.75, 1, 1.5, 2, 3];

export async function loadDefaults() {
  try {
    const { defaults } = await chrome.storage.local.get('defaults');
    return { ...DEFAULTS, ...(defaults || {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveDefaults(values) {
  await chrome.storage.local.set({ defaults: values });
}

// Highest available scale that doesn't exceed the wanted one (the screenshot's
// resolution caps it: 2x on Retina, 1x on a regular screen).
export function pickScale(wanted, available) {
  const ok = available.filter((s) => s <= wanted + 1e-6);
  return ok.length ? ok[ok.length - 1] : available[0];
}
