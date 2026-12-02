import { loadDefaults, saveDefaults, SCALES } from './settings.js';

const $ = (id) => document.getElementById(id);

for (const s of SCALES) {
  const o = document.createElement('option');
  o.value = s;
  o.textContent = `${s}×${s > 1 ? ' (needs a Retina screen above 1×)' : ''}`;
  $('scale').append(o);
}
$('videoScale').append(new Option('Auto: the biggest that still looks good under the limit', 'auto'));
for (const s of SCALES) $('videoScale').append(new Option(`${s}×`, s));

const values = await loadDefaults();
$('scale').value = values.scale;
$('compression').value = values.compression;
$('compressionValue').textContent = values.compression;
$('colors').value = values.colors;
$('limit').value = values.videoLimitMB;
$('videoScale').value = String(values.videoScale);
$('toPhotos').checked = !!values.toPhotos;

// Is the Photos helper (photos-helper/install.sh) there, and has macOS given it access?
async function checkHelper() {
  const el = $('photosStatus');
  const r = await chrome.runtime.sendMessage({ type: 'photosHelper' }).catch((e) => ({ ok: false, missing: true, error: e.message }));
  el.classList.toggle('error', !!r && !r.missing && (!r.ok || r.access === 'denied'));
  if (!r || r.missing) el.textContent = 'Needs the Photos helper (macOS only). Run photos-helper/install.sh from the TweetDL folder, then reopen this page.';
  else if (!r.ok) el.textContent = `The Photos helper didn't answer: ${r.error}`;
  else if (r.access === 'allowed') el.textContent = 'Helper installed. It can add to Photos (only add: it can\'t see or change your library).';
  else if (r.access === 'denied') el.textContent = 'Photos access was turned down. Allow it in System Settings → Privacy & Security → Photos → TweetDL Photos.';
  else el.textContent = 'Helper installed. macOS will ask once to let it add to Photos and to read your Downloads folder.';
}
checkHelper();

let timer = 0;
async function save() {
  values.scale = Number($('scale').value);
  values.compression = Number($('compression').value);
  values.colors = Number($('colors').value);
  if (Number($('limit').value) > 0) values.videoLimitMB = Number($('limit').value);
  values.videoScale = $('videoScale').value === 'auto' ? 'auto' : Number($('videoScale').value);
  values.toPhotos = $('toPhotos').checked;
  $('compressionValue').textContent = values.compression;
  await saveDefaults(values);
  $('saved').textContent = 'Saved';
  clearTimeout(timer);
  timer = setTimeout(() => { $('saved').textContent = ''; }, 1200);
}
$('scale').addEventListener('change', save);
$('compression').addEventListener('input', save);
$('colors').addEventListener('change', save);
$('limit').addEventListener('input', save);
$('videoScale').addEventListener('change', save);
$('toPhotos').addEventListener('change', () => { save(); checkHelper(); });
