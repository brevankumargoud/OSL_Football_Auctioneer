import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { oslApiPlugin } from './src/server/vitePlugin';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), oslApiPlugin()],
  resolve: {
    preserveSymlinks: true,
  },
  envPrefix: ['VITE_'],
  server: {
    port: 5173,
    host: true,
  },
});
