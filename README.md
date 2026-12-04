# K4B00M//STUDIO

Générateur de vidéos « slowed phonk » pour YouTube : un lien de musique + une image ou une vidéo
de la banque → une vidéo 1080p avec animation Y2K, prête à publier.

## Lancer

```bash
~/Bureau/k4b00m-studio/lancer.sh
```

(ou `cd ~/Bureau/k4b00m-studio && npm run dev`, puis ouvrir http://localhost:5174)

## Utilisation

1. **01 Source audio** : colle le lien YouTube, règle vitesse / tonalité (mêmes réglages et même
   traitement du son que le convertisseur, recopiés à l'identique).
2. **02 Banque visuelle** : glisse tes images et vidéos dans la zone d'ajout, puis clique sur celle à utiliser.
   Les fichiers sont rangés dans `data/library/media`. « × » les déplace dans `data/library/corbeille` (récupérables).
3. **03 Animation Y2K** : particules néon (flottantes, neige, braises), couleur, densité, ambiance
   (slowed violet, nuit bleue, sombre, original), effets (halo, vignette, grain, aberration RVB, lignes CRT),
   texte optionnel. L'aperçu se met à jour tout seul.
4. **04 Génération** : la vidéo dure exactement la durée de la musique traitée.
   Résultat : MP4 1920×1080 30 i/s (H.264 + AAC 384 kb/s), miniature 1280×720, titre / description / tags YouTube.
5. **05 Archives** : toutes les vidéos produites (`data/output`).

## Fichiers

- `server/audio.js` : traitement du son (copie exacte du convertisseur, réglages « hq13 »)
- `server/particles.py` : animation des particules néon (boucle parfaite de 40 s, mise en cache dans `data/particles`)
- `server/visual.js` : ambiances et effets
- `server/index.js` : API (banque, aperçu, génération en parallèle)
- `src/` : interface React

## Installation (sur une autre machine Linux)

Prérequis : Node.js 20+, ffmpeg (avec rubberband, soxr, drawtext), yt-dlp, python3 avec numpy.

```bash
sudo apt install ffmpeg python3-numpy fonts-liberation fonts-lato
sudo snap install yt-dlp        # ou : pipx install yt-dlp
npm install
./lancer.sh                     # ouvre http://localhost:5174
```

Le dossier `data/` (banque d'images/vidéos, cache, vidéos générées) n'est pas dans le dépôt :
il est créé au premier lancement. Ajoute tes propres médias dans le bloc « Banque visuelle ».
# app-music
