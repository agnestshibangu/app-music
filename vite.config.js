import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Mot de passe d'accès (partage à distance) : actif seulement si K4B00M_PASSWORD est défini.
// Sans cette variable, l'appli reste en usage local, sans mot de passe.
const PASS = process.env.K4B00M_PASSWORD || '';
const motDePasse = () => ({
  name: 'k4b00m-auth',
  configureServer(server) {
    if (!PASS) return;
    server.middlewares.use((req, res, next) => {
      const h = req.headers.authorization || '';
      const given = h.startsWith('Basic ') ? Buffer.from(h.slice(6), 'base64').toString().split(':').slice(1).join(':') : '';
      if (given === PASS) return next();
      res.statusCode = 401;
      res.setHeader('WWW-Authenticate', 'Basic realm="K4B00M Studio"');
      res.end('Accès protégé');
    });
  },
});

export default defineConfig({
  plugins: [motDePasse(), react()],
  server: {
    port: 5174,
    strictPort: true,
    allowedHosts: true, // autorise le nom de domaine du tunnel
    watch: { ignored: ['**/data/**', '**/server/**'] },
    proxy: { '/api': 'http://localhost:3002' },
  },
});
