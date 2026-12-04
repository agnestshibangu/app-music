// Partie audio du « Convertisseur YouTube », RECOPIÉE À L'IDENTIQUE (réglages hq13).
// Ne pas modifier la chaîne de traitement : ce sont les réglages validés à l'écoute.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, renameSync } from 'node:fs';
import path from 'node:path';

let CACHE_DIR = '';
export function setCacheDir(dir) { CACHE_DIR = dir; }

/** Lance une commande sans shell et renvoie stdout. */
export function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d));
    proc.stderr.on('data', (d) => (stderr += d));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim().split('\n').slice(-3).join('\n') || `${cmd} a échoué (code ${code})`));
    });
  });
}

/** Extrait l'identifiant d'une vidéo YouTube, ou null si le lien n'est pas valide. */
export function getVideoId(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl).trim());
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id = null;
  if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com') {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else {
      const m = url.pathname.match(/^\/(shorts|embed|live)\/([^/]+)/);
      if (m) id = m[2];
    }
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

const infoCache = new Map();

export async function getInfo(id) {
  if (infoCache.has(id)) return infoCache.get(id);
  const out = await run('yt-dlp', [
    '--no-playlist', '--skip-download', '--print', '%(title)s\n%(duration)s\n%(uploader)s',
    '--', `https://www.youtube.com/watch?v=${id}`,
  ]);
  const [title, duration, uploader] = out.trim().split('\n');
  const info = {
    id,
    title,
    uploader,
    duration: Number(duration) || null,
    thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
  infoCache.set(id, info);
  return info;
}

const downloads = new Map(); // évite de télécharger deux fois la même vidéo en parallèle

/** Télécharge l'audio (une seule fois, mis en cache). */
export async function downloadAudio(id) {
  const existing = readdirSync(CACHE_DIR).find((f) => f.startsWith(`${id}.`) && !f.endsWith('.part'));
  if (existing) return path.join(CACHE_DIR, existing);
  if (!downloads.has(id)) {
    const p = run('yt-dlp', [
      // Meilleur flux audio sans compression de dynamique (« DRC »), Opus en priorité
      '--no-playlist', '-f', 'ba[acodec=opus][format_id!*=drc]/ba[format_id!*=drc]/ba/b',
      '-S', 'abr,asr', '-o', path.join(CACHE_DIR, '%(id)s.%(ext)s'),
      '--', `https://www.youtube.com/watch?v=${id}`,
    ]).finally(() => downloads.delete(id));
    downloads.set(id, p);
  }
  await downloads.get(id);
  const file = readdirSync(CACHE_DIR).find((f) => f.startsWith(`${id}.`) && !f.endsWith('.part'));
  if (!file) throw new Error('Téléchargement introuvable après yt-dlp');
  return path.join(CACHE_DIR, file);
}

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export function safeName(title) {
  return (title || 'audio').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'audio';
}

/**
 * Construit la chaîne de filtres audio exactement comme le convertisseur.
 * Renvoie { filter, label, tag, SR }.
 */
export function buildAudioFilter({ speed, semitones, linked, bass }) {
    const SR = 48000;
    const hqResample = `aresample=${SR}:resampler=soxr:precision=33:cheby=1`;

    const filters = ['aformat=sample_fmts=fltp', hqResample];
    let label;
    if (linked) {
      // Changer la fréquence d'échantillonnage modifie vitesse ET tonalité (comme un vinyle)
      if (speed !== 1) filters.push(`asetrate=${SR}*${speed}`, hqResample);
      const st = 12 * Math.log2(speed);
      label = `x${speed.toFixed(2)} (vinyle ${st >= 0 ? '+' : ''}${st.toFixed(1)}st)`;
    } else {
      // Rubber Band seulement si nécessaire (sinon le son d'origine n'est pas retouché)
      if (speed !== 1 || semitones !== 0) {
        const ratio = Math.pow(2, semitones / 12);
        // Formants « décalés » : le timbre descend avec la tonalité, comme un vrai slowed.
        // (« préservés » gonflait les 400-630 Hz -> son nasillard de « boîte de conserve ».)
        // Moteur R3 (« finer ») de Rubber Band : bien plus stable dans les basses que le moteur R2
        // par défaut. ffmpeg ne l'expose pas par son nom : on active le drapeau EngineFiner (0x20000000).
        const ENGINE_FINER = 0x20000000;
        filters.push(
          `rubberband=tempo=${speed}:pitch=${ratio}:formant=shifted:pitchq=quality` +
            `:transients=${ENGINE_FINER}:channels=together`
        );
      }
      label = `x${speed.toFixed(2)} ${semitones >= 0 ? '+' : ''}${semitones}st`;
    }

    if (bass) {
      filters.push(
        // Basses en mono sous 120 Hz : plus de flottement gauche/droite, grave stable et centré
        'acrossover=split=120:order=4th[blo][bhi]',
        '[blo]pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1[blm]',
        '[blm][bhi]amix=inputs=2:normalize=0',
        'volume=-5dB', //                          marge pour éviter la saturation
        'highpass=f=25:poles=2', //                coupe les infra-basses inaudibles qui brouillent le son
        'bass=g=6:f=85:w=0.7', //                  basses plus profondes (étagère grave)
        'equalizer=f=60:t=q:w=1.4:g=2', //         « punch » du kick / sub
        'equalizer=f=200:t=q:w=0.9:g=4', //        rondeur / chaleur (corps des voix et instruments)
        'equalizer=f=300:t=q:w=1.2:g=-1', //       léger nettoyage des bas-médiums (garde la netteté)
        'equalizer=f=3200:t=q:w=1.2:g=-1.5', //    adoucit légèrement le haut-médium
        // Aigus adaptatifs : la brillance n'est ajoutée QUE quand il y a des basses.
        // Passages aigus seuls (voix a cappella, intro guitare, hi-hats…) -> son d'origine, pas agressif.
        'asplit=3[m][h][sc]',
        '[h]highpass=f=6500:poles=2,volume=0.45[hb]', //          couche « air » (~ +1,5 dB au-dessus de 6,5 kHz, plus discrète)
        '[sc]lowpass=f=150:poles=2[lo]', //                        détecteur de basses
        '[hb][lo]sidechaingate=threshold=0.04:ratio=4:range=0.05:attack=15:release=300:knee=4[air]',
        '[m][air]amix=inputs=2:normalize=0',
        'deesser=i=0.2:m=0.5:f=0.5:s=o', //        adoucit les « s » et « t » sifflants
        'acompressor=threshold=-12dB:ratio=1.8:attack=30:release=220:knee=4:makeup=1', // compression plus douce et plus ronde
        'volume=+2dB' //                           le limiteur n'agit presque plus -> basses sans pompage
      );
      label += ' bass+';
    }

    // Limiteur doux contre la saturation (y compris entre les échantillons après encodage)
    filters.push('alimiter=limit=0.85:attack=5:release=150:asc=1:level=0');

  const filter = filters.join(',').replace(/,\[/g, ';[');
  const tag = `${linked ? 'v' : 'i'}_${speed}_${linked ? 0 : semitones}_${bass ? 'b' : 'n'}_hq13`;
  return { filter, label, tag, SR };
}

/** Rend l'audio traité en FLAC 24 bits (sans perte), mis en cache. */
export async function renderAudio(input, id, opts, outDir) {
  const { filter, label, tag, SR } = buildAudioFilter(opts);
  const outPath = path.join(outDir, `${id}_${tag}.flac`);
  if (!existsSync(outPath)) {
    const tmp = `${outPath}.tmp.flac`;
    await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-vn', '-map_metadata', '-1', '-af', filter,
      '-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', '-compression_level', '8', '-ar', String(SR), tmp]);
    renameSync(tmp, outPath);
  }
  return { path: outPath, label };
}
