import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Vite builds the React front end into dist/. In development the Node server (server/server.js
 * --dev) runs Vite as middleware, so the app and /api/* share one origin and port.
 */
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
