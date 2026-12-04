import express from 'express';
import { spawn } from 'node:child_process';
import {
  createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, rmSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import {
  run, getVideoId, getInfo, downloadAudio, clamp, safeName, setCacheDir, renderAudio,
} from './audio.js';
import {
  normalizeVisual, particleKey, buildBakeGraph, buildChunkGraph, spaced, COLORS, FPS, LOOP_SECONDS,
  AMBIANCES, STYLES,
} from './visual.js';
import { montagePlan, segmentFilter } from './montage.js';
import { createHash } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const D = (...p) => path.join(ROOT, 'data', ...p);
const DIRS = {
  cache: D('cache'), audio: D('audio'), media: D('library', 'media'), thumbs: D('library', 'thumbs'),
  trash: D('library', 'corbeille'), particles: D('particles'), work: D('work'), output: D('output'), preview: D('preview'), fonts: D('fonts'), montage: D('montage'), proxy: D('proxy'),
};
for (const d of Object.values(DIRS)) mkdirSync(d, { recursive: true });
// Rendus interrompus (serveur arrêté pendant une génération) : on nettoie leurs fichiers temporaires
for (const d of readdirSync(DIRS.work)) rmSync(path.join(DIRS.work, d), { recursive: true, force: true });
for (const d of [DIRS.particles, DIRS.montage, DIRS.proxy]) for (const f of readdirSync(d)) if (f.includes('.tmp.')) rmSync(path.join(d, f), { force: true });
setCacheDir(DIRS.cache);
const DIST_DIR = path.join(ROOT, 'dist');
const PORT = process.env.API_PORT || 3002;

const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.avif'];
const VIDEO_EXT = ['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.gif'];
const mediaType = (name) => {
  const ext = path.extname(name).toLowerCase();
  return IMAGE_EXT.includes(ext) ? 'image' : VIDEO_EXT.includes(ext) ? 'video' : null;
};

const app = express();

// Mot de passe optionnel (partage à distance) : actif seulement si K4B00M_PASSWORD est défini
if (process.env.K4B00M_PASSWORD) {
  app.use((req, res, next) => {
    const h = req.headers.authorization || '';
    const given = h.startsWith('Basic ') ? Buffer.from(h.slice(6), 'base64').toString().split(':').slice(1).join(':') : '';
    if (given === process.env.K4B00M_PASSWORD) return next();
    res.set('WWW-Authenticate', 'Basic realm="K4B00M Studio"').status(401).send('Accès protégé');
  });
}

// ---------------------------------------------------------------- outils
async function probeDuration(file) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(out.trim()) || 0;
}

/** Lance une commande en suivant sa progression (lignes "PROGRESS x" ou -progress de ffmpeg). */
function runProgress(cmd, args, onLine) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    let stderr = '';
    let buf = '';
    proc.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      lines.forEach(onLine);
    });
    proc.stderr.on('data', (d) => (stderr += d));
    proc.on('error', reject);
    proc.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(stderr.trim().split('\n').slice(-3).join('\n') || `${cmd} a échoué`))
    );
  });
}

// ---------------------------------------------------------------- banque d'images et de vidéos
async function makeThumb(name) {
  const src = path.join(DIRS.media, name);
  const out = path.join(DIRS.thumbs, `${name}.jpg`);
  if (existsSync(out)) return;
  const isVideo = mediaType(name) === 'video';
  const args = ['-y', '-v', 'error'];
  if (isVideo) args.push('-ss', '1');
  args.push('-i', src, '-frames:v', '1', '-vf', 'scale=480:270:force_original_aspect_ratio=increase,crop=480:270', '-q:v', '4', '-update', '1', out);
  try {
    await run('ffmpeg', args);
  } catch {
    if (isVideo) await run('ffmpeg', ['-y', '-v', 'error', '-i', src, '-frames:v', '1', '-vf', 'scale=480:270:force_original_aspect_ratio=increase,crop=480:270', '-update', '1', out]);
  }
}

const durations = new Map();
async function mediaItem(name) {
  const type = mediaType(name);
  const file = path.join(DIRS.media, name);
  const st = statSync(file);
  let duration = null;
  if (type === 'video') {
    const key = `${name}:${st.size}`;
    if (!durations.has(key)) durations.set(key, await probeDuration(file).catch(() => 0));
    duration = durations.get(key);
  }
  return {
    id: name,
    type,
    name: path.parse(name).name,
    size: st.size,
    added: st.mtimeMs,
    duration,
    url: `/api/library/file/${encodeURIComponent(name)}`,
    thumb: `/api/library/thumb/${encodeURIComponent(name)}`,
  };
}

app.get('/api/library', async (_req, res) => {
  const names = readdirSync(DIRS.media).filter((n) => mediaType(n) && !n.startsWith('.'));
  const items = [];
  for (const n of names) {
    try {
      await makeThumb(n);
      items.push(await mediaItem(n));
    } catch (e) {
      console.error('miniature impossible', n, e.message);
    }
  }
  items.sort((a, b) => b.added - a.added);
  res.json(items);
});

/** Envoi d'un fichier : le corps de la requête EST le fichier (pas de limite de taille, écrit en flux). */
app.post('/api/library/upload', (req, res) => {
  const original = path.basename(String(req.query.name || ''));
  if (!mediaType(original)) return res.status(400).json({ error: 'Format non pris en charge (images : jpg, png, webp… / vidéos : mp4, mov, webm…).' });
  const parsed = path.parse(original);
  const base = parsed.name.replace(/[^\p{L}\p{N} _.()-]+/gu, '').trim().slice(0, 80) || 'media';
  let name = `${base}${parsed.ext.toLowerCase()}`;
  for (let i = 2; existsSync(path.join(DIRS.media, name)); i++) name = `${base} (${i})${parsed.ext.toLowerCase()}`;
  const tmp = path.join(DIRS.media, `.${randomUUID()}.part`);
  const out = createWriteStream(tmp);
  req.pipe(out);
  out.on('finish', async () => {
    try {
      renameSync(tmp, path.join(DIRS.media, name));
      await makeThumb(name);
      res.json(await mediaItem(name));
    } catch (e) {
      res.status(500).json({ error: `Fichier illisible : ${e.message}` });
    }
  });
  out.on('error', (e) => res.status(500).json({ error: e.message }));
  req.on('aborted', () => rmSync(tmp, { force: true }));
});

/** Suppression = déplacement dans data/library/corbeille (récupérable). */
app.delete('/api/library/:id', (req, res) => {
  const name = path.basename(req.params.id);
  const src = path.join(DIRS.media, name);
  if (!existsSync(src)) return res.status(404).json({ error: 'Introuvable' });
  renameSync(src, path.join(DIRS.trash, `${Date.now()}_${name}`));
  rmSync(path.join(DIRS.thumbs, `${name}.jpg`), { force: true });
  res.json({ ok: true });
});

app.get('/api/library/file/:id', (req, res) => res.sendFile(path.join(DIRS.media, path.basename(req.params.id))));
app.get('/api/library/thumb/:id', (req, res) => {
  const f = path.join(DIRS.thumbs, `${path.basename(req.params.id)}.jpg`);
  existsSync(f) ? res.sendFile(f) : res.status(404).end();
});

// ---------------------------------------------------------------- particules (boucles en cache)
const particleJobs = new Map();
function ensureParticles(v, onProgress = () => {}) {
  if (v.style === 'none') return Promise.resolve(null);
  const key = particleKey(v);
  const out = path.join(DIRS.particles, `${key}.mp4`);
  if (existsSync(out)) return Promise.resolve(out);
  if (!particleJobs.has(key)) {
    const tmp = path.join(DIRS.particles, `${key}.tmp.mp4`);
    const p = runProgress('python3', [path.join(__dirname, 'particles.py'), '--style', v.style, '--color', COLORS[v.color].hex,
      '--density', String(v.density), '--out', tmp], (l) => {
      const m = l.match(/^PROGRESS ([\d.]+)/);
      if (m) particleJobs.get(key)?.listeners.forEach((fn) => fn(Number(m[1])));
    })
      .then(() => { renameSync(tmp, out); return out; })
      .finally(() => particleJobs.delete(key));
    particleJobs.set(key, { p, listeners: new Set() });
  }
  const job = particleJobs.get(key);
  job.listeners.add(onProgress);
  return job.p;
}

// ---------------------------------------------------------------- polices de la signature
// Polices proposées (installées sur l'ordi) + celles ajoutées par l'utilisateur dans data/fonts.
const BUILTIN_FONTS = [
  ['signature', 'LiberationSansNarrow-Italic.ttf', 'K4B00M — ta signature'],
  ['narrow-bold', 'LiberationSansNarrow-BoldItalic.ttf', 'Étroite grasse italique'],
  ['italic', 'LiberationSans-Italic.ttf', 'Italique'],
  ['bold-italic', 'LiberationSans-BoldItalic.ttf', 'Grasse italique'],
  ['lato-black', 'Lato-BlackItalic.ttf', 'Lato Black italique'],
  ['lato-thin', 'Lato-ThinItalic.ttf', 'Lato fine italique'],
  ['nimbus-narrow', 'NimbusSansNarrow-BoldOblique.otf', 'Nimbus étroite grasse'],
  ['serif', 'FreeSerifItalic.ttf', 'Serif italique'],
  ['serif-bold', 'C059-BdIta.otf', 'Serif grasse italique'],
];
const FONT_EXT = ['.ttf', '.otf'];
let systemFonts = new Map();
run('fc-list', ['--format', '%{file}\n']).then((out) => {
  systemFonts = new Map(out.split('\n').filter(Boolean).map((f) => [path.basename(f), f]));
}).catch(() => {});

function listFonts() {
  const list = BUILTIN_FONTS.filter(([, file]) => systemFonts.has(file)).map(([id, file, label]) => ({ id, label, file: systemFonts.get(file) }));
  for (const f of readdirSync(DIRS.fonts)) {
    if (FONT_EXT.includes(path.extname(f).toLowerCase())) list.push({ id: `user:${f}`, label: `${path.parse(f).name} (ajoutée)`, file: path.join(DIRS.fonts, f) });
  }
  return list;
}
function fontFile(id) {
  const fonts = listFonts();
  return (fonts.find((f) => f.id === id) || fonts[0])?.file;
}

/** Prépare la signature : fichier texte + police. null si désactivée. */
function makeSig(v, dir) {
  const g = v.signature;
  if (!g.on) return null;
  const file = fontFile(g.font);
  if (!file) return null;
  const id = randomUUID().slice(0, 8);
  const lines = (g.spaced ? spaced(g.text) : g.text).split('\n');
  const textFiles = lines.map((l, i) => {
    const f = path.join(dir, `signature_${id}_${i}.txt`);
    writeFileSync(f, l.length ? l : ' ');
    return f;
  });
  return { textFiles, fontFile: file };
}

app.get('/api/fonts', (_req, res) => res.json(listFonts().map(({ id, label }) => ({ id, label }))));
app.get('/api/fonts/file/:id', (req, res) => {
  const f = fontFile(req.params.id);
  f ? res.sendFile(f) : res.status(404).end();
});
app.post('/api/fonts/upload', (req, res) => {
  const original = path.basename(String(req.query.name || ''));
  const ext = path.extname(original).toLowerCase();
  if (!FONT_EXT.includes(ext)) return res.status(400).json({ error: 'Police au format .ttf ou .otf uniquement.' });
  const name = `${path.parse(original).name.replace(/[^A-Za-z0-9 _-]+/g, '').trim().slice(0, 60) || 'police'}${ext}`;
  const out = createWriteStream(path.join(DIRS.fonts, name));
  req.pipe(out);
  out.on('finish', () => res.json({ id: `user:${name}`, label: `${path.parse(name).name} (ajoutée)` }));
  out.on('error', (e) => res.status(500).json({ error: e.message }));
});

/** Image de fond fixe (ambiance + effets) calculée une fois. Source = image, ou une image extraite d'une vidéo. */
async function bakeBackground(srcFile, v, sig, out, atSecond = null) {
  const args = ['-y', '-v', 'error'];
  if (atSecond != null) args.push('-ss', String(atSecond));
  args.push('-i', srcFile, '-filter_complex', buildBakeGraph(v, sig), '-map', '[vout]', '-frames:v', '1', '-update', '1', out);
  await run('ffmpeg', args);
}

// ---------------------------------------------------------------- aperçu
app.post('/api/preview', express.json(), async (req, res) => {
  try {
    const name = path.basename(String(req.body.mediaId || ''));
    const src = path.join(DIRS.media, name);
    if (!name || !existsSync(src)) return res.status(400).json({ error: 'Choisis une image ou une vidéo dans la banque.' });
    const v = normalizeVisual(req.body.visual);
    const id = randomUUID().slice(0, 8);
    const sig = makeSig(v, DIRS.preview);
    const baked = path.join(DIRS.preview, `${id}_fond.png`);
    const isVideo = mediaType(name) === 'video';
    await bakeBackground(src, v, sig, baked, isVideo ? 2 : null);
    const out = path.join(DIRS.preview, `${id}.jpg`);
    const args = ['-y', '-v', 'error', '-i', baked];
    if (v.style !== 'none') {
      const pt = path.join(DIRS.preview, `${id}_pt.png`);
      await run('python3', [path.join(__dirname, 'particles.py'), '--style', v.style, '--color', COLORS[v.color].hex,
        '--density', String(v.density), '--frame', '9.4', '--out', pt]);
      args.push('-i', pt);
    }
    args.push('-filter_complex', buildChunkGraph(v, { still: true }), '-map', '[vout]', '-frames:v', '1', '-q:v', '2', '-update', '1', out);
    await run('ffmpeg', args);
    // ménage : on ne garde que les 30 derniers aperçus
    const old = readdirSync(DIRS.preview).map((f) => ({ f, t: statSync(path.join(DIRS.preview, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    old.slice(60).forEach(({ f }) => rmSync(path.join(DIRS.preview, f), { force: true }));
    res.json({ url: `/api/preview/${id}.jpg` });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: `Aperçu impossible : ${e.message}` });
  }
});
app.get('/api/preview/:f', (req, res) => res.sendFile(path.join(DIRS.preview, path.basename(req.params.f))));

// ---------------------------------------------------------------- montage (édition rapide du fond)
// Limite les fils de calcul de chaque ffmpeg : sinon chaque processus réserve beaucoup de mémoire
const FF_LIGHT = ['-threads', '4'];

/** Mémoire vive disponible (Go). */
function availableGB() {
  try {
    const m = readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+)/);
    if (m) return Number(m[1]) / 1048576;
  } catch { /* pas de /proc */ }
  return os.freemem() / 1073741824;
}

const pending = new Map(); // évite de calculer deux fois la même chose en parallèle
function once(key, fn) {
  if (!pending.has(key)) pending.set(key, fn().finally(() => pending.delete(key)));
  return pending.get(key);
}
const mediaKey = (name, extra) => {
  const st = statSync(path.join(DIRS.media, name));
  return createHash('sha1').update(`${name}|${st.size}|${st.mtimeMs}|${extra}`).digest('hex').slice(0, 16);
};

/**
 * Copie de travail 1920x1080 30 i/s d'une vidéo de fond (mise en cache).
 * Décoder du 4K à chaque rendu demandait ~2 Go par processus : la copie 1080p en demande ~1 Go et va plus vite.
 */
function ensureProxy(mediaName) {
  const key = mediaKey(mediaName, 'proxy-v1');
  const out = path.join(DIRS.proxy, `${key}.mp4`);
  if (existsSync(out)) return Promise.resolve(out);
  return once(`proxy:${key}`, async () => {
    const tmp = path.join(DIRS.proxy, `${key}.tmp.mp4`);
    await run('ffmpeg', ['-y', '-v', 'error', ...FF_LIGHT, '-i', path.join(DIRS.media, mediaName),
      '-vf', `fps=${FPS},scale=1920:1080:force_original_aspect_ratio=increase:flags=lanczos,crop=1920:1080,setsar=1`,
      '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '15', '-g', String(FPS), '-pix_fmt', 'yuv420p', ...FF_LIGHT, tmp]);
    renameSync(tmp, out);
    return out;
  });
}

/** Construit (ou reprend du cache) le clip monté. Renvoie son chemin, ou null si pas de montage. */
function ensureMontage(mediaName, m) {
  if (m.kind === 'none') return Promise.resolve(null);
  const isVideo = mediaType(mediaName) === 'video';
  const key = mediaKey(mediaName, `${m.kind}|${m.flash}|montage-v2`);
  const out = path.join(DIRS.montage, `${key}.mp4`);
  if (existsSync(out)) return Promise.resolve(out);
  return once(`montage:${key}`, async () => {
    const src = isVideo ? await ensureProxy(mediaName) : path.join(DIRS.media, mediaName);
    const srcDuration = isVideo ? await probeDuration(src) : 0;
    const plan = montagePlan(m.kind, { isVideo, srcDuration, flash: m.flash });
    if (!plan) return null;
    const enc = ['-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '16', '-pix_fmt', 'yuv420p', '-g', String(FPS), ...FF_LIGHT];
    const tmp = path.join(DIRS.montage, `${key}.tmp.mp4`);
    if (plan.graph) {
      await run('ffmpeg', ['-y', '-v', 'error', ...FF_LIGHT, '-i', src, '-filter_complex', plan.graph, '-map', '[vout]', ...enc, tmp]);
    } else {
      // segment par segment (peu de mémoire), puis recollage sans réencodage
      const dir = path.join(DIRS.montage, `${key}.tmp.d`);
      mkdirSync(dir, { recursive: true });
      const files = [];
      for (const [i, [a, b, speed, extra]] of plan.segments.entries()) {
        const f = path.join(dir, `seg_${String(i).padStart(3, '0')}.mp4`);
        await run('ffmpeg', ['-y', '-v', 'error', ...FF_LIGHT, '-ss', a.toFixed(3), '-t', (b - a).toFixed(3), '-i', src,
          '-vf', segmentFilter(speed, extra), ...enc, f]);
        files.push(f);
      }
      const list = path.join(dir, 'liste.txt');
      writeFileSync(list, files.map((f) => `file '${f}'`).join('\n'));
      await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', tmp]);
      rmSync(dir, { recursive: true, force: true });
    }
    renameSync(tmp, out);
    return out;
  });
}

app.post('/api/montage-preview', express.json(), async (req, res) => {
  try {
    const name = path.basename(String(req.body.mediaId || ''));
    if (!name || !existsSync(path.join(DIRS.media, name))) return res.status(400).json({ error: 'Choisis un média dans la banque.' });
    const v = normalizeVisual({ montage: req.body.montage });
    const out = await ensureMontage(name, v.montage);
    if (!out) return res.status(400).json({ error: 'Cet effet ne s\'applique qu\'aux vidéos.' });
    res.json({ url: `/api/montage/${path.basename(out)}` });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: `Montage impossible : ${e.message}` });
  }
});
app.get('/api/montage/:f', (req, res) => res.sendFile(path.join(DIRS.montage, path.basename(req.params.f))));

// ---------------------------------------------------------------- test du son (sans générer la vidéo)
// Même traitement que la vidéo finale ; le résultat est gardé en cache et resservira à la génération.
app.post('/api/audio-test', express.json(), async (req, res) => {
  const id = getVideoId(req.body?.url);
  if (!id) return res.status(400).json({ error: 'Lien YouTube invalide.' });
  try {
    const opts = {
      speed: clamp(Number(req.body.speed) || 1, 0.5, 2),
      semitones: clamp(Number(req.body.pitch) || 0, -12, 12),
      linked: req.body.mode === 'linked',
      bass: req.body.bass !== false,
    };
    const input = await downloadAudio(id);
    const audio = await renderAudio(input, id, opts, DIRS.audio);
    res.json({ url: `/api/audio/${encodeURIComponent(path.basename(audio.path))}`, label: audio.label });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: `Test du son impossible : ${e.message}` });
  }
});
app.get('/api/audio/:f', (req, res) => {
  const f = path.join(DIRS.audio, path.basename(req.params.f));
  existsSync(f) ? res.sendFile(f) : res.status(404).end();
});

// ---------------------------------------------------------------- infos musique
app.post('/api/info', express.json(), async (req, res) => {
  const id = getVideoId(req.body?.url);
  if (!id) return res.status(400).json({ error: 'Lien YouTube invalide.' });
  try {
    res.json(await getInfo(id));
  } catch (e) {
    res.status(502).json({ error: `Impossible de lire la vidéo : ${e.message}` });
  }
});

// ---------------------------------------------------------------- textes YouTube
function youtubeText(info, { speed, semitones, linked, bass }) {
  const tags = [];
  if (speed < 1) tags.push('slowed');
  else if (speed > 1) tags.push('sped up');
  const st = linked ? 12 * Math.log2(speed) : semitones;
  if (!linked && st < 0 && speed >= 1) tags.push('pitched down');
  if (bass) tags.push('bass boosted');
  const suffix = tags.length ? ` (${tags.join(' + ')})` : '';
  const title = `${info.title}${suffix}`.slice(0, 100);
  const hashtags = ['#phonk', '#slowed', '#slowedphonk', '#phonkmusic', '#k4b00m'];
  const description = [
    `${info.title}${suffix}`,
    '',
    `🎵 Original : ${info.title} — ${info.uploader}`,
    `🎚️ Version : vitesse ×${speed.toFixed(2)}${linked ? ' (vinyle)' : `, ${semitones >= 0 ? '+' : ''}${semitones} demi-tons`}${bass ? ', basses renforcées' : ''}`,
    '',
    '🔔 Abonne-toi pour plus de phonk slowed : https://www.youtube.com/@K4B00M-r1b',
    '',
    'Tous les droits sur la musique appartiennent à leurs auteurs respectifs.',
    '',
    hashtags.join(' '),
  ].join('\n');
  const words = info.title.split(/\s*[-–x×&,]\s*|\s+\(|\)\s*/i).map((s) => s.trim()).filter((s) => s.length > 1);
  const tagList = [...new Set([...words, 'phonk', 'slowed', 'slowed phonk', 'phonk slowed', 'drift phonk', 'phonk music',
    tags.includes('bass boosted') ? 'bass boosted' : null, 'K4B00M'].filter(Boolean))];
  return { title, description, tags: tagList.join(', ') };
}

// ---------------------------------------------------------------- génération (tâches en arrière-plan)
const jobs = new Map();
const STAGES = [
  ['audio', 'Téléchargement de la musique'],
  ['traitement', 'Traitement audio (vitesse, tonalité, son)'],
  ['montage', 'Montage du fond (effets vidéo)'],
  ['particules', 'Calcul des particules néon'],
  ['rendu', 'Rendu vidéo'],
  ['final', 'Assemblage image + son'],
];

app.post('/api/generate', express.json(), async (req, res) => {
  const id = getVideoId(req.body?.url);
  if (!id) return res.status(400).json({ error: 'Lien YouTube invalide.' });
  const mediaName = path.basename(String(req.body.mediaId || ''));
  if (!mediaName || !existsSync(path.join(DIRS.media, mediaName))) {
    return res.status(400).json({ error: 'Choisis une image ou une vidéo dans la banque.' });
  }
  const audioOpts = {
    speed: clamp(Number(req.body.speed) || 1, 0.5, 2),
    semitones: clamp(Number(req.body.pitch) || 0, -12, 12),
    linked: req.body.mode === 'linked',
    bass: req.body.bass !== false,
  };
  const v = normalizeVisual(req.body.visual);
  const job = {
    id: randomUUID().slice(0, 10), status: 'running', stage: 'audio', stageLabel: STAGES[0][1], progress: 0,
    stages: STAGES.map(([k, l]) => ({ key: k, label: l })), started: Date.now(), error: null, result: null,
  };
  jobs.set(job.id, job);
  res.json({ jobId: job.id });
  generate(job, id, mediaName, audioOpts, v).catch((e) => {
    console.error(e);
    job.status = 'error';
    job.error = e.message;
  });
});

const setStage = (job, key, progress) => {
  job.stage = key;
  job.stageLabel = STAGES.find(([k]) => k === key)[1];
  job.progress = progress;
};

async function generate(job, ytId, mediaName, audioOpts, v) {
  const info = await getInfo(ytId);
  const input = await downloadAudio(ytId);
  setStage(job, 'traitement', 0.08);
  const audio = await renderAudio(input, ytId, audioOpts, DIRS.audio);
  const duration = await probeDuration(audio.path);
  if (!duration) throw new Error('Durée audio introuvable');

  setStage(job, 'montage', 0.15);
  const montage = await ensureMontage(mediaName, v.montage);

  setStage(job, 'particules', 0.22);
  const particles = await ensureParticles(v, (p) => { job.progress = 0.22 + 0.13 * p; });

  setStage(job, 'rendu', 0.35);
  const work = path.join(DIRS.work, job.id);
  mkdirSync(work, { recursive: true });
  const srcIsVideo = mediaType(mediaName) === 'video';
  const src = montage || (srcIsVideo ? await ensureProxy(mediaName) : path.join(DIRS.media, mediaName));
  const isVideo = !!montage || srcIsVideo;
  const sig = makeSig(v, work);
  let bgFile = src;
  let bgDuration = 0;
  if (isVideo) bgDuration = await probeDuration(src);
  else {
    bgFile = path.join(work, 'fond.png');
    await bakeBackground(src, v, sig, bgFile);
  }

  // Découpe en morceaux rendus en parallèle (beaucoup plus rapide), puis recollés sans réencodage.
  const totalFrames = Math.ceil(duration * FPS);
  // Nombre de morceaux en parallèle : limité par les cœurs ET par la mémoire libre (≈1,1 Go par morceau vidéo,
  // 0,7 Go par morceau image), en gardant 3,5 Go pour le reste de l'ordinateur.
  const perChunk = isVideo ? 1.1 : 0.7;
  const memSlots = Math.floor((availableGB() - 3.5) / perChunk);
  const nChunks = Math.max(1, Math.min(6, memSlots, Math.floor(os.cpus().length / 2), Math.ceil(totalFrames / (FPS * 10))));
  const per = Math.ceil(totalFrames / nChunks);
  const done = new Array(nChunks).fill(0);
  const chunkFiles = [];
  await Promise.all(Array.from({ length: nChunks }, (_, i) => {
    const startF = i * per;
    const frames = Math.min(per, totalFrames - startF);
    const start = startF / FPS;
    const out = path.join(work, `morceau_${String(i).padStart(2, '0')}.mp4`);
    chunkFiles[i] = out;
    const args = ['-y', '-v', 'error', '-nostats', '-progress', 'pipe:1'];
    if (isVideo) args.push('-threads', '2', '-stream_loop', '-1', '-i', bgFile);
    else args.push('-loop', '1', '-framerate', String(FPS), '-i', bgFile);
    if (particles) args.push('-threads', '2', '-stream_loop', '-1', '-i', particles);
    const fadeOutAt = i === nChunks - 1 ? duration - 2.5 - start : null;
    const bgFrames = Math.max(1, Math.round(bgDuration * FPS));
    const graph = buildChunkGraph(v, {
      isVideo, sig, seed: i + 1, fadeIn: i === 0, fadeOutAt,
      bgSkip: isVideo ? startF % bgFrames : 0, ptSkip: startF % (LOOP_SECONDS * FPS),
    });
    args.push('-filter_complex', graph,
      '-map', '[vout]', '-frames:v', String(frames), '-r', String(FPS),
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-g', String(FPS * 2), '-pix_fmt', 'yuv420p', '-threads', '4', '-filter_threads', '2',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', out);
    return runProgress('ffmpeg', args, (l) => {
      const m = l.match(/^frame=(\d+)/);
      if (m) {
        done[i] = Number(m[1]) / frames;
        job.progress = 0.35 + 0.57 * (done.reduce((a, b) => a + b, 0) / nChunks);
      }
    });
  }));

  setStage(job, 'final', 0.93);
  writeFileSync(path.join(work, 'liste.txt'), chunkFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}h${pad(now.getMinutes())}`;
  const baseName = `${safeName(info.title)} [${audio.label}] ${stamp}`.replace(/[\\/:*?"<>|]+/g, '');
  const outFile = path.join(DIRS.output, `${baseName}.mp4`);
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(work, 'liste.txt'), '-i', audio.path,
    '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '384k', '-ar', '48000',
    '-t', duration.toFixed(3), '-movflags', '+faststart', outFile]);
  // Miniature YouTube 1280x720
  const thumb = path.join(DIRS.output, `${baseName}.jpg`);
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(Math.min(12, duration / 3)), '-i', outFile, '-frames:v', '1',
    '-vf', 'scale=1280:720', '-q:v', '2', '-update', '1', thumb]);
  const yt = youtubeText(info, audioOpts);
  const meta = {
    file: `${baseName}.mp4`, thumb: `${baseName}.jpg`, created: Date.now(), duration, source: info, audio: { ...audioOpts, label: audio.label },
    media: mediaName, visual: v, youtube: yt,
  };
  writeFileSync(path.join(DIRS.output, `${baseName}.json`), JSON.stringify(meta, null, 2));
  rmSync(work, { recursive: true, force: true });
  job.result = withUrls(meta);
  job.status = 'done';
  job.progress = 1;
}

const withUrls = (m) => ({
  ...m,
  videoUrl: `/api/output/${encodeURIComponent(m.file)}`,
  downloadUrl: `/api/output/${encodeURIComponent(m.file)}?dl=1`,
  thumbUrl: `/api/output/${encodeURIComponent(m.thumb)}`,
  thumbDownloadUrl: `/api/output/${encodeURIComponent(m.thumb)}?dl=1`,
});

app.get('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Tâche inconnue' });
  res.json({ ...job, elapsed: (Date.now() - job.started) / 1000 });
});

app.get('/api/videos', (_req, res) => {
  const list = readdirSync(DIRS.output).filter((f) => f.endsWith('.json')).map((f) => {
    try { return withUrls(JSON.parse(readFileSync(path.join(DIRS.output, f), 'utf8'))); } catch { return null; }
  }).filter((m) => m && existsSync(path.join(DIRS.output, m.file)));
  list.sort((a, b) => b.created - a.created);
  res.json(list);
});

app.get('/api/output/:f', (req, res) => {
  const f = path.join(DIRS.output, path.basename(req.params.f));
  if (!existsSync(f)) return res.status(404).send('Fichier introuvable');
  req.query.dl ? res.download(f) : res.sendFile(f);
});

app.get('/api/options', (_req, res) => res.json({
  ambiances: Object.fromEntries(Object.entries(AMBIANCES).map(([k, a]) => [k, a.label])),
  colors: COLORS, styles: STYLES,
}));

if (existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(DIST_DIR, 'index.html')));
}

app.listen(PORT, () => console.log(`K4B00M Studio — API prête sur http://localhost:${PORT}`));
