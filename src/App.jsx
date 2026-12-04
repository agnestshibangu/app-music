import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// ------------------------------------------------------------------ réglages audio (identiques au convertisseur)
const PRESETS = [
  { name: 'Original', speed: 1, pitch: 0, mode: 'independent' },
  { name: 'Nightcore', speed: 1.25, pitch: 0, mode: 'linked' },
  { name: 'Slowed', speed: 0.8, pitch: 0, mode: 'linked' },
  { name: 'Daycore', speed: 0.85, pitch: -3, mode: 'independent' },
  { name: 'Plus rapide', speed: 1.15, pitch: 0, mode: 'independent' },
  { name: '+1 ton', speed: 1, pitch: 2, mode: 'independent' },
  { name: '-1 ton', speed: 1, pitch: -2, mode: 'independent' },
];

const STYLES = [
  ['float', 'Flottantes'],
  ['snow', 'Neige'],
  ['rise', 'Braises'],
  ['none', 'Aucune'],
];
const COLORS = [
  ['vert', 'Vert fluo', '#39ff14'],
  ['violet', 'Violet', '#b026ff'],
  ['cyan', 'Cyan', '#00e5ff'],
  ['rose', 'Rose', '#ff2bd6'],
  ['blanc', 'Blanc', '#e8f0ff'],
];
const AMBIANCES = [
  ['violet', 'Slowed violet'],
  ['nuit', 'Nuit bleue'],
  ['sombre', 'Sombre'],
  ['original', 'Original'],
];
const DENSITIES = [
  [0.5, 'Faible'],
  [1, 'Normale'],
  [1.6, 'Forte'],
];
const FX = [
  ['glow', 'Halo néon'],
  ['vignette', 'Vignette'],
  ['grain', 'Grain film'],
  ['lunettes3d', 'Lunettes 3D'],
  ['degrade', 'Dégradé violet'],
];

// [clé, libellé, utilisable sur une image ?]
const MONTAGES = [
  ['none', 'Aucun', true],
  ['rampe', 'Rampe de vitesse', false],
  ['boomerang', 'Boomerang', false],
  ['ralenti', 'Ralenti fluide', false],
  ['respiration', 'Zoom respiration', true],
  ['punch', 'Zoom punch', true],
  ['tremblement', 'Tremblement', true],
];
const MONTAGE_HELP = {
  none: 'Le fond est utilisé tel quel.',
  rampe: 'Courbe de vitesse : 3 s normal → 10 s accélérés en ~2 s (avec traînée) → ralenti → retour en douceur. En boucle.',
  boomerang: 'Passages de 2,5 s joués à l\'endroit puis à l\'envers.',
  ralenti: 'Toute la vidéo à 0,5× avec images lissées.',
  respiration: 'Zoom lent avant / arrière, en continu.',
  punch: 'Petit coup de zoom toutes les 2 s, qui retombe en douceur.',
  tremblement: 'Léger tremblement de caméra, style caméra à l\'épaule.',
};

const fmt = (sec) => {
  if (!sec && sec !== 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};
const looksLikeYoutube = (u) => /(youtube\.com|youtu\.be)\//i.test(u);

async function api(url, body, method = body ? 'POST' : 'GET') {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}

function uploadFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/library/upload?name=${encodeURIComponent(file.name)}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* vide */ }
      xhr.status < 300 ? resolve(data) : reject(new Error(data.error || `Erreur ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('Envoi interrompu'));
    xhr.send(file);
  });
}

// ------------------------------------------------------------------ petits composants
function Panel({ code, title, children, className = '', aside }) {
  return (
    <section className={`panel ${className}`}>
      <header className="panel-head">
        <span className="panel-code">{code}</span>
        <h2>{title}</h2>
        <span className="panel-rule" />
        {aside}
      </header>
      {children}
    </section>
  );
}

function Seg({ options, value, onChange }) {
  return (
    <div className="seg">
      {options.map(([v, label]) => (
        <button type="button" key={String(v)} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Copy({ label, value, multiline }) {
  const [ok, setOk] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setOk(true);
      setTimeout(() => setOk(false), 1500);
    } catch { /* presse-papiers indisponible */ }
  };
  return (
    <div className="copy">
      <div className="copy-head">
        <span>{label}</span>
        <button type="button" onClick={copy}>{ok ? 'COPIÉ ✓' : 'COPIER'}</button>
      </div>
      {multiline ? <textarea readOnly value={value} rows={7} /> : <input readOnly value={value} />}
    </div>
  );
}

function Result({ r, compact }) {
  return (
    <div className={compact ? 'result compact' : 'result'}>
      <video controls preload="metadata" poster={r.thumbUrl} src={r.videoUrl} />
      <div className="dl">
        <a className="btn" href={r.downloadUrl}>⬇ VIDÉO MP4</a>
        <a className="btn ghost" href={r.thumbDownloadUrl}>⬇ MINIATURE</a>
      </div>
      {r.youtube && (
        <>
          <Copy label="Titre YouTube" value={r.youtube.title} />
          <Copy label="Description" value={r.youtube.description} multiline />
          <Copy label="Tags" value={r.youtube.tags} />
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ application
export default function App() {
  // audio
  const [url, setUrl] = useState('');
  const [info, setInfo] = useState(null);
  const [infoLoading, setInfoLoading] = useState(false);
  const [speed, setSpeed] = useState(0.85);
  const [pitch, setPitch] = useState(-4);
  const [mode, setMode] = useState('independent');
  const [bass, setBass] = useState(true);
  // banque
  const [library, setLibrary] = useState([]);
  const [libLoading, setLibLoading] = useState(true);
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState(null);
  const [uploads, setUploads] = useState([]);
  const [drag, setDrag] = useState(false);
  // animation
  const [style, setStyle] = useState('float');
  const [color, setColor] = useState('vert');
  const [density, setDensity] = useState(1);
  const [ambiance, setAmbiance] = useState('violet');
  const [fx, setFx] = useState({ glow: true, vignette: true, grain: true, lunettes3d: false, degrade: false });
  const [montage, setMontage] = useState({ kind: 'none', flash: true });
  const [montageClip, setMontageClip] = useState(null);
  const [montageLoading, setMontageLoading] = useState(false);
  const [audioTest, setAudioTest] = useState(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [sig, setSig] = useState({ on: true, text: 'K4B00M', font: 'signature', pos: 'centre', size: 'l', spaced: true });
  const [fonts, setFonts] = useState([]);
  const fontInput = useRef(null);
  const setSigField = (k) => (val) => setSig((s) => ({ ...s, [k]: val }));
  // aperçu / génération
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [job, setJob] = useState(null);
  const [videos, setVideos] = useState([]);
  const [error, setError] = useState('');
  const fileInput = useRef(null);

  const visual = useMemo(
    () => ({ style, color, density, ambiance, fx, montage, signature: sig }),
    [style, color, density, ambiance, fx, montage, sig]
  );

  const loadLibrary = useCallback(async () => {
    try {
      const items = await api('/api/library');
      setLibrary(items);
      setSelected((s) => s ?? items[0]?.id ?? null);
    } catch (e) {
      setError(e.message);
    } finally {
      setLibLoading(false);
    }
  }, []);
  const loadVideos = useCallback(() => api('/api/videos').then(setVideos).catch(() => {}), []);
  const loadFonts = useCallback(() => api('/api/fonts').then(setFonts).catch(() => {}), []);
  useEffect(() => {
    loadLibrary();
    loadVideos();
    loadFonts();
  }, [loadLibrary, loadVideos, loadFonts]);

  // charge la police choisie dans le navigateur pour l'aperçu du nom
  useEffect(() => {
    if (!sig.font || typeof FontFace === 'undefined') return;
    const face = new FontFace(`sig-${sig.font}`, `url(/api/fonts/file/${encodeURIComponent(sig.font)})`);
    face.load().then((f) => document.fonts.add(f)).catch(() => {});
  }, [sig.font]);

  const addFont = async (file) => {
    try {
      const res = await fetch(`/api/fonts/upload?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur');
      await loadFonts();
      setSig((s) => ({ ...s, font: data.id }));
    } catch (e) {
      setError(`Police : ${e.message}`);
    }
  };

  // infos de la musique
  useEffect(() => {
    setInfo(null);
    if (!looksLikeYoutube(url)) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      setInfoLoading(true);
      try {
        const data = await api('/api/info', { url });
        if (!cancelled) {
          setInfo(data);
          setError('');
        }
      } catch (e) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setInfoLoading(false);
      }
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [url]);

  // aperçu automatique
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      setPreviewLoading(true);
      try {
        const data = await api('/api/preview', { mediaId: selected, visual });
        if (!cancelled) setPreview(data.url);
      } catch (e) {
        if (!cancelled) setError(e.message);
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [selected, visual]);

  // suivi de la génération
  const jobId = job?.id;
  const jobRunning = job?.status === 'running';
  useEffect(() => {
    if (!jobId || !jobRunning) return;
    const t = setInterval(async () => {
      try {
        const j = await api(`/api/jobs/${jobId}`);
        setJob(j);
        if (j.status === 'done') loadVideos();
      } catch (e) {
        setJob((p) => ({ ...p, status: 'error', error: e.message }));
      }
    }, 1000);
    return () => clearInterval(t);
  }, [jobId, jobRunning, loadVideos]);

  const addFiles = async (files) => {
    for (const file of files) {
      const key = `${file.name}-${Date.now()}`;
      setUploads((u) => [...u, { key, name: file.name, p: 0 }]);
      try {
        const item = await uploadFile(file, (p) =>
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, p } : x)))
        );
        setLibrary((l) => [item, ...l]);
        setSelected(item.id);
      } catch (e) {
        setError(`${file.name} : ${e.message}`);
      } finally {
        setUploads((u) => u.filter((x) => x.key !== key));
      }
    }
  };

  const removeMedia = async (item) => {
    if (!window.confirm(`Retirer « ${item.name} » de la banque ?\n(Il sera déplacé dans data/library/corbeille, récupérable.)`)) return;
    try {
      await api(`/api/library/${encodeURIComponent(item.id)}`, null, 'DELETE');
      setLibrary((l) => l.filter((x) => x.id !== item.id));
      if (selected === item.id) setSelected(null);
    } catch (e) {
      setError(e.message);
    }
  };

  const testAudio = async () => {
    setError('');
    setAudioTest(null);
    setAudioLoading(true);
    try {
      setAudioTest(await api('/api/audio-test', { url, speed, pitch, mode, bass }));
    } catch (e) {
      setError(e.message);
    } finally {
      setAudioLoading(false);
    }
  };
  // le test devient obsolète dès qu'on change un réglage
  useEffect(() => setAudioTest(null), [url, speed, pitch, mode, bass]);

  const previewMontage = async () => {
    setError('');
    setMontageLoading(true);
    try {
      const data = await api('/api/montage-preview', { mediaId: selected, montage });
      setMontageClip(data.url);
    } catch (e) {
      setError(e.message);
    } finally {
      setMontageLoading(false);
    }
  };
  useEffect(() => setMontageClip(null), [selected, montage]);
  // effets réservés aux vidéos : on les retire si on choisit une image
  const selectedType = library.find((m) => m.id === selected)?.type;
  useEffect(() => {
    const def = MONTAGES.find(([k]) => k === montage.kind);
    if (selectedType === 'image' && def && !def[2]) setMontage((m) => ({ ...m, kind: 'none' }));
  }, [selectedType, montage.kind]);

  const generate = async () => {
    setError('');
    try {
      const { jobId: id } = await api('/api/generate', { url, speed, pitch, mode, bass, mediaId: selected, visual });
      setJob({ id, status: 'running', progress: 0, stageLabel: 'Initialisation…', stages: [] });
    } catch (e) {
      setError(e.message);
    }
  };

  const linkedSemitones = 12 * Math.log2(speed);
  const newDuration = info?.duration ? info.duration / speed : null;
  const shown = library.filter((m) => filter === 'all' || m.type === filter);
  const selectedItem = library.find((m) => m.id === selected);
  const canGenerate = looksLikeYoutube(url) && selected && !jobRunning;
  const stageIdx = job?.stages?.findIndex((x) => x.key === job.stage) ?? -1;

  return (
    <div className="shell">
      <div className="scan" aria-hidden />
      <header className="top">
        <div className="brand">
          <div className="sigil" aria-hidden>
            <span />
          </div>
          <div>
            <h1>
              K4B00M<span>//</span>STUDIO
            </h1>
            <p>UNITÉ DE PRODUCTION AUDIOVISUELLE — PHONK SLOWED</p>
          </div>
        </div>
        <div className="status">
          <span className="dot" /> SYSTÈME OPÉRATIONNEL
          <span className="sep">|</span> BANQUE : {library.length} MÉDIAS
          <span className="sep">|</span> ARCHIVES : {videos.length}
        </div>
      </header>

      <main className="grid">
        <div className="col">
          {/* ---------------------------------------------------- 01 AUDIO */}
          <Panel code="01" title="Source audio">
            <label className="field">
              <span>Lien YouTube de la musique</span>
              <input type="url" placeholder="https://www.youtube.com/watch?v=…" value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
            {infoLoading && <div className="muted blink">ANALYSE DU SIGNAL…</div>}
            {info && (
              <div className="track">
                <img src={info.thumbnail} alt="" />
                <div>
                  <strong>{info.title}</strong>
                  <div className="muted">
                    {info.uploader} · {fmt(info.duration)}
                    {newDuration && (
                      <>
                        {' '}→ <b>{fmt(newDuration)}</b>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="chips">
              {PRESETS.map((p) => (
                <button
                  type="button"
                  key={p.name}
                  className={p.speed === speed && p.pitch === pitch && p.mode === mode ? 'chip on' : 'chip'}
                  onClick={() => {
                    setSpeed(p.speed);
                    setPitch(p.pitch);
                    setMode(p.mode);
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>

            <Seg
              value={mode}
              onChange={setMode}
              options={[
                ['independent', 'Vitesse et tonalité séparées'],
                ['linked', 'Effet vinyle (liées)'],
              ]}
            />

            <label className="slider">
              <div className="slider-head">
                <span>Vitesse</span>
                <strong>×{speed.toFixed(2)}</strong>
              </div>
              <input type="range" min="0.5" max="2" step="0.01" value={speed}
                onChange={(e) => setSpeed(Number(e.target.value))} onDoubleClick={() => setSpeed(1)} />
              <div className="scale"><span>×0.5</span><span>×1</span><span>×2</span></div>
            </label>

            <label className={mode === 'linked' ? 'slider off' : 'slider'}>
              <div className="slider-head">
                <span>Tonalité (demi-tons)</span>
                <strong>
                  {mode === 'linked'
                    ? `${linkedSemitones >= 0 ? '+' : ''}${linkedSemitones.toFixed(1)} (lié)`
                    : `${pitch > 0 ? '+' : ''}${pitch}`}
                </strong>
              </div>
              <input type="range" min="-12" max="12" step="0.5" value={mode === 'linked' ? linkedSemitones : pitch}
                disabled={mode === 'linked'} onChange={(e) => setPitch(Number(e.target.value))} onDoubleClick={() => setPitch(0)} />
              <div className="scale"><span>-12</span><span>0</span><span>+12</span></div>
            </label>

            <label className="toggle">
              <input type="checkbox" checked={bass} onChange={(e) => setBass(e.target.checked)} />
              <span className="switch" />
              <span>
                <strong>Son amélioré</strong> <span className="muted">— basses profondes et solides (réglages validés)</span>
              </span>
            </label>

            <div className="audiotest">
              <button type="button" className="btn" disabled={!looksLikeYoutube(url) || audioLoading} onClick={testAudio}>
                {audioLoading ? 'TRAITEMENT DU SON…' : '▶ TESTER LE SON'}
              </button>
              <span className="muted small">Écoute le résultat avec ces réglages, sans générer la vidéo.</span>
              {audioLoading && <div className="muted blink">TÉLÉCHARGEMENT ET TRAITEMENT (≈ 30 s À 1 MIN)…</div>}
              {audioTest && <audio controls autoPlay src={audioTest.url} />}
            </div>
          </Panel>

          {/* ---------------------------------------------------- 02 BANQUE */}
          <Panel
            code="02"
            title="Banque visuelle"
            aside={<Seg value={filter} onChange={setFilter} options={[['all', 'Tout'], ['image', 'Images'], ['video', 'Vidéos']]} />}
          >
            <div
              className={drag ? 'drop on' : 'drop'}
              onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                addFiles([...e.dataTransfer.files]);
              }}
              onClick={() => fileInput.current?.click()}
            >
              <input ref={fileInput} type="file" multiple accept="image/*,video/*" hidden
                onChange={(e) => {
                  addFiles([...e.target.files]);
                  e.target.value = '';
                }} />
              <strong>+ AJOUTER DES MÉDIAS</strong>
              <span>Glisse ici tes images (jpg, png, webp) et vidéos (mp4, mov, webm), ou clique</span>
            </div>
            {uploads.map((u) => (
              <div className="upl" key={u.key}>
                <span>{u.name}</span>
                <div className="bar"><i style={{ width: `${Math.round(u.p * 100)}%` }} /></div>
              </div>
            ))}
            {libLoading ? (
              <div className="muted blink">INDEXATION DE LA BANQUE…</div>
            ) : (
              <div className="bank">
                {shown.map((m) => (
                  <figure key={m.id} className={m.id === selected ? 'tile on' : 'tile'} onClick={() => setSelected(m.id)} title={m.name}>
                    <img src={m.thumb} alt="" loading="lazy" />
                    <span className={`tag ${m.type}`}>{m.type === 'video' ? `VID ${fmt(m.duration)}` : 'IMG'}</span>
                    <button type="button" className="del" aria-label="Retirer"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeMedia(m);
                      }}>×</button>
                    <figcaption>{m.name}</figcaption>
                  </figure>
                ))}
                {!shown.length && <div className="muted">Aucun média. Ajoute des images ou des vidéos.</div>}
              </div>
            )}
          </Panel>
        </div>

        <div className="col">
          {/* ---------------------------------------------------- 03 ANIMATION */}
          <Panel code="03" title="Animation Y2K">
            <div className="viewport">
              <span className="corner tl" /><span className="corner tr" /><span className="corner bl" /><span className="corner br" />
              {montageClip ? (
                <video src={montageClip} autoPlay loop muted playsInline controls />
              ) : preview ? (
                <img src={preview} alt="Aperçu" />
              ) : (
                <div className="muted">Sélectionne un média</div>
              )}
              {(previewLoading || montageLoading) && (
                <div className="vp-busy">{montageLoading ? 'MONTAGE EN COURS…' : "RENDU DE L'APERÇU…"}</div>
              )}
              <div className="vp-label">APERÇU 1920×1080 {selectedItem ? `· ${selectedItem.name}` : ''}</div>
            </div>

            <div className="montbox">
              <div className="opt">
                <span className="opt-label">Montage du fond</span>
                <div className="seg">
                  {MONTAGES.map(([k, label, img]) => {
                    const off = selectedItem?.type === 'image' && !img;
                    return (
                      <button type="button" key={k} disabled={off} title={off ? 'Réservé aux vidéos' : ''}
                        className={montage.kind === k ? 'on' : ''} onClick={() => setMontage((m) => ({ ...m, kind: k }))}>
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="muted small mont-help">{MONTAGE_HELP[montage.kind]}</div>
              {montage.kind !== 'none' && (
                <div className="mont-actions">
                  {montage.kind === 'rampe' && (
                    <button type="button" className={montage.flash ? 'chip on' : 'chip'} onClick={() => setMontage((m) => ({ ...m, flash: !m.flash }))}>
                      {montage.flash ? '■' : '□'} Flash d'impact
                    </button>
                  )}
                  <button type="button" className="chip" disabled={!selected || montageLoading} onClick={previewMontage}>
                    ▶ Aperçu du montage
                  </button>
                  {montageClip && (
                    <button type="button" className="chip" onClick={() => setMontageClip(null)}>Revenir à l'image</button>
                  )}
                </div>
              )}
            </div>

            <div className="opt">
              <span className="opt-label">Particules néon</span>
              <Seg value={style} onChange={setStyle} options={STYLES} />
            </div>
            {style !== 'none' && (
              <>
                <div className="opt">
                  <span className="opt-label">Couleur</span>
                  <div className="swatches">
                    {COLORS.map(([k, label, hex]) => (
                      <button type="button" key={k} className={k === color ? 'sw on' : 'sw'} onClick={() => setColor(k)} title={label}>
                        <i style={{ background: hex, boxShadow: `0 0 14px ${hex}` }} />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="opt">
                  <span className="opt-label">Densité</span>
                  <Seg value={density} onChange={setDensity} options={DENSITIES} />
                </div>
              </>
            )}
            <div className="opt">
              <span className="opt-label">Ambiance</span>
              <Seg value={ambiance} onChange={setAmbiance} options={AMBIANCES} />
            </div>
            <div className="opt">
              <span className="opt-label">Effets</span>
              <div className="fx">
                {FX.map(([k, label]) => (
                  <button type="button" key={k} className={fx[k] ? 'chip on' : 'chip'} onClick={() => setFx((f) => ({ ...f, [k]: !f[k] }))}>
                    {fx[k] ? '■' : '□'} {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="sigbox">
              <label className="toggle">
                <input type="checkbox" checked={sig.on} onChange={(e) => setSigField('on')(e.target.checked)} />
                <span className="switch" />
                <span><strong>Signature</strong> <span className="muted">— ton nom en surimpression, sans fond</span></span>
              </label>
              {sig.on && (
                <>
                  <div className="sig-sample" style={{ fontFamily: `'sig-${sig.font}', 'Chakra Petch', sans-serif` }}>
                    {sig.spaced ? sig.text.split('\n').map((l) => [...l].join(' ')).join('\n') : sig.text}
                  </div>
                  <div className="opt">
                    <span className="opt-label">Nom</span>
                    <div className="textrow">
                      <textarea className="sig-input" value={sig.text} rows={Math.min(4, Math.max(1, sig.text.split('\n').length))}
                        placeholder={'K4B00M\n(Entrée = retour à la ligne)'} onChange={(e) => setSigField('text')(e.target.value)} />
                      <Seg value={sig.spaced} onChange={setSigField('spaced')} options={[[true, 'E s p a c é'], [false, 'Serré']]} />
                    </div>
                  </div>
                  <div className="opt">
                    <span className="opt-label">Police</span>
                    <div className="textrow">
                      <select value={sig.font} onChange={(e) => setSigField('font')(e.target.value)}>
                        {fonts.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                      </select>
                      <button type="button" className="chip" onClick={() => fontInput.current?.click()}>+ Ajouter une police</button>
                      <input ref={fontInput} type="file" accept=".ttf,.otf" hidden
                        onChange={(e) => { if (e.target.files[0]) addFont(e.target.files[0]); e.target.value = ''; }} />
                    </div>
                  </div>
                  <div className="opt">
                    <span className="opt-label">Position</span>
                    <Seg value={sig.pos} onChange={setSigField('pos')}
                      options={[['centre', 'Centre'], ['haut', 'Haut'], ['bas', 'Bas'], ['coin', 'Coin']]} />
                  </div>
                  <div className="opt">
                    <span className="opt-label">Taille</span>
                    <Seg value={sig.size} onChange={setSigField('size')}
                      options={[['s', 'S'], ['m', 'M'], ['l', 'L'], ['xl', 'XL']]} />
                  </div>
                </>
              )}
            </div>
          </Panel>

          {/* ---------------------------------------------------- 04 GÉNÉRATION */}
          <Panel code="04" title="Génération" className="gen">
            <button type="button" className="launch" disabled={!canGenerate} onClick={generate}>
              <span>{jobRunning ? 'PRODUCTION EN COURS' : 'GÉNÉRER LA VIDÉO'}</span>
            </button>
            {!canGenerate && !jobRunning && (
              <div className="muted small">{!looksLikeYoutube(url) ? '› Colle un lien YouTube (01)' : '› Sélectionne un média (02)'}</div>
            )}
            {error && <div className="err">⚠ {error}</div>}

            {job && (
              <div className="job">
                <div className="job-head">
                  <span>{job.status === 'done' ? 'TERMINÉ' : job.status === 'error' ? 'ÉCHEC' : job.stageLabel}</span>
                  <span>
                    {Math.round((job.progress || 0) * 100)}% · {fmt(job.elapsed || 0)}
                  </span>
                </div>
                <div className="bar big"><i style={{ width: `${Math.round((job.progress || 0) * 100)}%` }} /></div>
                <ol className="stages">
                  {(job.stages || []).map((s, i) => (
                    <li key={s.key} className={job.status === 'done' || i < stageIdx ? 'ok' : i === stageIdx ? 'now' : ''}>
                      {s.label}
                    </li>
                  ))}
                </ol>
                {job.status === 'error' && <div className="err">⚠ {job.error}</div>}
              </div>
            )}

            {job?.status === 'done' && job.result && <Result r={job.result} />}
          </Panel>
        </div>
      </main>

      {/* ---------------------------------------------------- 05 ARCHIVES */}
      <Panel code="05" title="Archives de production" className="archives">
        {videos.length ? (
          <div className="arch">
            {videos.map((v) => (
              <details key={v.file} className="arch-item">
                <summary>
                  <img src={v.thumbUrl} alt="" />
                  <div>
                    <strong>{v.youtube?.title || v.file}</strong>
                    <span className="muted">
                      {new Date(v.created).toLocaleString('fr-FR')} · {fmt(v.duration)} · {v.audio?.label}
                    </span>
                  </div>
                </summary>
                <Result r={v} compact />
              </details>
            ))}
          </div>
        ) : (
          <div className="muted">Aucune vidéo produite pour l'instant.</div>
        )}
      </Panel>

      <footer className="foot">K4B00M//STUDIO — à utiliser avec des musiques dont tu as les droits ou l'autorisation de diffusion.</footer>
    </div>
  );
}
