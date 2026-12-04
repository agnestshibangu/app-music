// Montage rapide du fond : rampe de vitesse, boomerang, ralenti, zooms, tremblement.
// Produit un clip 1920x1080 30 i/s (mis en cache) qui sert ensuite de fond vidéo en boucle.
// Les effets « par segments » sont rendus segment par segment (peu de mémoire), puis recollés.
import { W, H, FPS } from './visual.js';

/**
 * Vitesses en « cloche » pour la rampe : on part de 1×, on monte jusqu'à un pic puis on redescend.
 * Choisies pour que `srcSec` secondes de source ne durent plus que `outSec` secondes.
 */
function bellSpeeds(n, srcSec, outSec) {
  const seg = srcSec / n;
  const shape = Array.from({ length: n }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / n) ** 2);
  const total = (smax) => shape.reduce((a, k) => a + seg / (1 + (smax - 1) * k), 0);
  let lo = 1, hi = 60;
  for (let it = 0; it < 50; it++) {
    const mid = (lo + hi) / 2;
    if (total(mid) > outSec) lo = mid; else hi = mid;
  }
  return shape.map((k) => 1 + (hi - 1) * k);
}

/** Filtre d'un segment lu à la vitesse `speed` (traînée si rapide, images lissées si lent). */
export function segmentFilter(speed, extra = '') {
  const f = [];
  if (speed > 2.5) f.push(`tmix=frames=${Math.min(7, Math.round(speed / 1.5))}`); // traînée de vitesse
  f.push(`setpts=(PTS-STARTPTS)/${speed.toFixed(4)}`);
  if (speed < 0.9) f.push(`framerate=fps=${FPS}`); // ralenti lissé (fondu entre images)
  f.push(`fps=${FPS}`);
  if (extra) f.push(extra);
  f.push('format=yuv420p');
  return f.join(',');
}

/**
 * Plan du montage. La source vidéo est déjà une copie 1920x1080 30 i/s.
 * Renvoie { graph } (un seul passage ffmpeg) ou { segments: [[début, fin, vitesse, filtreEnPlus]] }, ou null.
 */
export function montagePlan(kind, { isVideo, srcDuration = 0, flash = true }) {
  if (kind === 'none') return null;

  // ------------------------------------------------ zooms et tremblement : fonctionnent aussi sur une image
  if (['respiration', 'punch', 'tremblement'].includes(kind)) {
    const N = FPS * 10; // boucle de 10 s, parfaitement périodique
    const z = {
      respiration: `1.06+0.06*sin(2*PI*on/${N})`,
      punch: `1.02+0.12*exp(-mod(on,${FPS * 2})/5)`, // coup de zoom toutes les 2 s qui retombe doucement
      tremblement: '1.06',
    }[kind];
    const sx = kind === 'tremblement' ? '+18*sin(on*1.7)*sin(on*0.31)' : '';
    const sy = kind === 'tremblement' ? '+12*sin(on*2.3+1)*sin(on*0.27)' : '';
    const zp = `zoompan=z='${z}':x='iw/2-(iw/zoom/2)${sx}':y='ih/2-(ih/zoom/2)${sy}':d=1:s=${W}x${H}:fps=${FPS}`;
    if (!isVideo) {
      // image agrandie 2× avant le zoom : mouvement fluide (sous-pixel)
      return { graph: `[0:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W * 2}:${H * 2},setsar=1,loop=loop=-1:size=1,${zp},trim=end_frame=${N},format=yuv420p[vout]` };
    }
    const len = Math.min(srcDuration || 30, 60);
    return { graph: `[0:v]trim=end=${len.toFixed(3)},${zp},format=yuv420p[vout]` };
  }

  if (!isVideo) return null;
  const dur = Math.max(1, srcDuration);
  const parts = [];

  if (kind === 'rampe') {
    // Cycle : 3 s normal -> 10 s de source accélérés en ~2 s (courbe de vitesse) -> ralenti 0,4× -> retour en douceur
    const unit = { normal: 3, ramp: 10, slow: 2, ease: 1.5 };
    const cycleSrc = unit.normal + unit.ramp + unit.slow + unit.ease;
    const cycles = Math.max(1, Math.floor(Math.min(dur, 66) / cycleSrc));
    const k = dur < cycleSrc ? dur / cycleSrc : 1; // source trop courte : on rétrécit le cycle
    const rampSpeeds = bellSpeeds(8, unit.ramp * k, 2 * k);
    let t = 0;
    for (let c = 0; c < cycles; c++) {
      parts.push([t, t + unit.normal * k, 1]);
      t += unit.normal * k;
      const seg = (unit.ramp * k) / rampSpeeds.length;
      rampSpeeds.forEach((sp) => { parts.push([t, t + seg, sp]); t += seg; });
      parts.push([t, t + unit.slow * k, 0.4, flash ? 'fade=t=in:st=0:d=0.3:color=white' : '']);
      t += unit.slow * k;
      parts.push([t, t + unit.ease * k, 0.7]);
      t += unit.ease * k;
    }
  } else if (kind === 'boomerang') {
    const piece = Math.min(2.5, dur / 2); // aller puis retour en arrière
    const cycles = Math.max(1, Math.min(8, Math.floor(Math.min(dur, 40) / piece)));
    for (let c = 0; c < cycles; c++) {
      parts.push([c * piece, (c + 1) * piece, 1]);
      parts.push([c * piece, (c + 1) * piece, 1, 'reverse']);
    }
  } else if (kind === 'ralenti') {
    parts.push([0, Math.min(dur, 30), 0.5]);
  } else return null;
  return { segments: parts };
}
