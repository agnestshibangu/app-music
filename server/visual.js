// Rendu visuel Y2K : fond (image ou vidéo) + ambiance + effets + particules néon.
// Ordre identique partout (aperçu, fond image, fond vidéo) -> l'aperçu est fidèle au résultat :
//   fond -> ambiance -> dégradé violet -> halo -> lunettes 3D -> vignette -> signature
//        -> particules néon (mode écran, par-dessus tout) -> grain -> fondus

export const W = 1920;
export const H = 1080;
export const FPS = 30;
export const LOOP_SECONDS = 40; // durée de la boucle de particules

export const AMBIANCES = {
  original: { label: 'Original', filter: '' },
  violet: {
    label: 'Slowed violet',
    filter:
      "hue=h=38:s=1.05,colorbalance=rs=0.12:gs=-0.15:bs=0.18:rm=0.18:gm=-0.16:bm=0.12:rh=0.08:gh=-0.1:bh=0.05," +
      "curves=all='0/0 0.25/0.12 0.5/0.32 0.75/0.6 1/0.93',eq=saturation=1.1",
  },
  nuit: {
    label: 'Nuit bleue',
    filter:
      "colorbalance=rs=-0.06:gs=-0.04:bs=0.2:rm=-0.04:gm=-0.03:bm=0.13:bh=0.04," +
      "curves=all='0/0 0.25/0.1 0.5/0.3 0.75/0.58 1/0.92',eq=saturation=1.05",
  },
  sombre: {
    label: 'Sombre',
    filter: "curves=all='0/0 0.25/0.13 0.5/0.36 0.75/0.65 1/0.95'",
  },
};

export const COLORS = {
  vert: { label: 'Vert fluo', hex: '39ff14' },
  violet: { label: 'Violet', hex: 'b026ff' },
  cyan: { label: 'Cyan', hex: '00e5ff' },
  rose: { label: 'Rose', hex: 'ff2bd6' },
  blanc: { label: 'Blanc', hex: 'e8f0ff' },
};

export const STYLES = { float: 'Flottantes', snow: 'Neige', rise: 'Braises', none: 'Aucune' };
export const DENSITIES = [0.5, 1, 1.6];


/** Montage (édition rapide du fond) : voir montage.js */
export const MONTAGES = {
  none: { label: 'Aucun', video: true, image: true },
  rampe: { label: 'Rampe de vitesse', video: true, image: false },
  boomerang: { label: 'Boomerang', video: true, image: false },
  ralenti: { label: 'Ralenti fluide', video: true, image: false },
  respiration: { label: 'Zoom respiration', video: true, image: true },
  punch: { label: 'Zoom punch', video: true, image: true },
  tremblement: { label: 'Tremblement', video: true, image: true },
};

/** Nettoie et valide les options envoyées par l'interface. */
export function normalizeVisual(o = {}) {
  const fx = o.fx || {};
  const m = o.montage || {};
  return {
    ambiance: AMBIANCES[o.ambiance] ? o.ambiance : 'violet',
    style: STYLES[o.style] ? o.style : 'float',
    color: COLORS[o.color] ? o.color : 'vert',
    density: DENSITIES.includes(Number(o.density)) ? Number(o.density) : 1,
    fx: {
      glow: fx.glow !== false,
      vignette: fx.vignette !== false,
      grain: fx.grain !== false,
      lunettes3d: !!fx.lunettes3d,
      degrade: !!fx.degrade,
    },
    montage: { kind: MONTAGES[m.kind] ? m.kind : 'none', flash: m.flash !== false },
    signature: normalizeSignature(o.signature),
  };
}

/** Signature (nom de la chaîne) en surimpression : texte blanc italique + ombre noire, comme la pochette K4B00M. */
export const SIG_SIZES = { s: 64, m: 110, l: 170, xl: 240 };
export const SIG_POS = ['centre', 'bas', 'haut', 'coin'];
export function normalizeSignature(o = {}) {
  // Retours à la ligne autorisés (4 lignes max) : c'est l'utilisateur qui les place
  const raw = typeof o.text === 'string' ? o.text : 'K4B00M';
  const lines = raw.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+$/, '').slice(0, 40)).slice(0, 4);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const text = lines.join('\n');
  return {
    on: o.on !== false && !!text.trim(),
    text: text.trim() ? text : 'K4B00M',
    font: typeof o.font === 'string' ? o.font.slice(0, 200) : 'signature',
    pos: SIG_POS.includes(o.pos) ? o.pos : 'centre',
    size: SIG_SIZES[o.size] ? o.size : 'l',
    spaced: o.spaced !== false,
  };
}

export const particleKey = (v) => `${v.style}_${COLORS[v.color].hex}_${v.density}`;

/** Texte espacé façon pochette : « K4B00M » -> « K 4 B 0 0 M » (ligne par ligne). */
export const spaced = (t) => t.split('\n').map((l) => [...l].join(' ')).join('\n');

/** Taille de la signature, réduite automatiquement si une ligne est trop longue pour l'écran. */
function signatureSize(g) {
  let fs = SIG_SIZES[g.size] * (g.pos === 'coin' ? 0.6 : 1);
  const lines = (g.spaced ? spaced(g.text) : g.text).split('\n');
  const longest = Math.max(...lines.map((l) => l.length));
  const maxW = g.pos === 'coin' ? W * 0.45 : W * 0.9;
  const estW = longest * fs * 0.47; // largeur moyenne d'un caractère ≈ 0,47 × la taille
  if (estW > maxW) fs *= maxW / estW;
  const maxH = H * 0.8;
  const estH = lines.length * fs * 1.2;
  if (estH > maxH) fs *= maxH / estH;
  return Math.max(24, Math.round(fs));
}

/**
 * Partie « fixe » de l'image (ambiance, dégradé, halo, effets, signature), sous forme de graphe ffmpeg.
 * Pour un fond image elle est calculée une seule fois ; pour un fond vidéo, à chaque image.
 */
function staticGraph(v, sig, inLabel, outLabel, extraBefore = '') {
  const g = [];
  let n = 0;
  const lab = () => `[s${n++}]`;
  let cur = lab();
  const amb = AMBIANCES[v.ambiance].filter;
  g.push(`${inLabel}${extraBefore}scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1` +
    `${amb ? ',' + amb : ''},format=gbrp${cur}`);
  if (v.fx.degrade) {
    // Dégradé violet en diagonale (violet électrique en haut à gauche -> pourpre profond en bas à droite)
    const nx = lab();
    g.push(`gradients=s=${W}x${H}:r=${FPS}:c0=0xd36bff:c1=0x7a2ff0:c2=0x1c0645:nb_colors=3:x0=0:y0=0:x1=${W}:y1=${H}:speed=0,format=gbrp[grd${n}]`);
    g.push(`${cur}[grd${n}]blend=all_mode=overlay:all_opacity=0.7${nx}`);
    cur = nx;
  }
  if (v.fx.glow) {
    // halo doux autour des zones lumineuses (néons, phares…)
    const a = lab(), b = lab(), c = lab(), nx = lab();
    g.push(`${cur}split${a}${b}`, `${b}scale=480:270,gblur=sigma=6,curves=all='0/0 0.5/0.15 1/0.8',scale=${W}:${H}${c}`,
      `${a}${c}blend=all_mode=screen:all_opacity=0.25${nx}`);
    cur = nx;
  }
  const post = [];
  // Lunettes 3D (anaglyphe) : rouge décalé à gauche, cyan à droite
  if (v.fx.lunettes3d) post.push('rgbashift=rh=-11:gh=6:bh=6:edge=smear');
  if (v.fx.vignette) post.push('vignette=angle=PI/4.5');
  // Signature par-dessus l'illustration, nette (après vignette et effets).
  // Une ligne = un drawtext (le retour à la ligne de drawtext affiche un caractère parasite).
  if (sig) {
    const sg = v.signature;
    const fs = signatureSize(sg);
    const sx = Math.max(2, Math.round(fs * 0.065));
    const sy = Math.max(2, Math.round(fs * 0.042));
    const lineH = Math.round(fs * 1.18);
    const n = sig.textFiles.length;
    const block = n * lineH - Math.round(fs * 0.18);
    const y0 = { centre: (H - block) / 2, bas: H - 110 - block, haut: 100, coin: H - 70 - block }[sg.pos];
    const x = sg.pos === 'coin' ? 'w-text_w-80' : '(w-text_w)/2';
    sig.textFiles.forEach((tf, i) => {
      post.push(`drawtext=fontfile='${sig.fontFile}':textfile='${tf}':fontsize=${fs}:fontcolor=white:` +
        `borderw=1:bordercolor=0x8a8a8a:shadowcolor=black:shadowx=${sx}:shadowy=${sy}:x=${x}:y=${Math.round(y0 + i * lineH)}`);
    });
  }
  g.push(`${cur}${post.length ? post.join(',') : 'null'}${outLabel}`);
  return g;
}

/** Fond image : calcule une fois l'image de fond finale (PNG). */
export function buildBakeGraph(v, sig) {
  return [...staticGraph(v, sig, '[0:v]', '[st]'), '[st]format=rgb24[vout]'].join(';');
}

/**
 * Graphe d'un morceau de vidéo. Entrée 0 = fond (PNG déjà calculé, ou vidéo), entrée 1 = particules.
 * opts : isVideo, sig, seed, fadeIn (bool), fadeOutAt (s, relatif au morceau) ou null, still.
 */
export function buildChunkGraph(v, { isVideo = false, sig = null, seed = 1, fadeIn = false, fadeOutAt = null, still = false,
  bgSkip = 0, ptSkip = 0 } = {}) {
  // Décalage au début de chaque morceau : on saute des images exactes (trim) plutôt que de « chercher » (-ss),
  // car -ss combiné à -stream_loop fait reboucler au mauvais endroit dans ffmpeg.
  const skip = (n) => (n > 0 ? `trim=start_frame=${n},setpts=PTS-STARTPTS,` : '');
  const g = [];
  if (isVideo) g.push(...staticGraph(v, sig, '[0:v]', '[bg]', `fps=${FPS},${skip(bgSkip)}`));
  else g.push(`[0:v]format=gbrp[bg]`);
  let cur = '[bg]';
  if (v.style !== 'none') {
    g.push(`[1:v]${skip(ptSkip)}format=gbrp[pt]`, `[bg]format=gbrp[bgr]`, `[bgr][pt]blend=all_mode=screen[mix]`);
    cur = '[mix]';
  }
  const post = [];
  if (v.fx.grain) post.push(`noise=alls=5:allf=${still ? 'u' : 't'}:all_seed=${seed}`);
  if (fadeIn) post.push('fade=t=in:st=0:d=1.5');
  if (fadeOutAt != null) post.push(`fade=t=out:st=${Math.max(0, fadeOutAt).toFixed(3)}:d=2.5`);
  post.push('format=yuv420p');
  g.push(`${cur}${post.join(',')}[vout]`);
  return g.join(';');
}
