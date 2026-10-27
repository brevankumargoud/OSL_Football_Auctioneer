import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    preserveSymlinks: true,
  },
  envPrefix: ['VITE_', 'SUPABASE_', 'PUBLISHABLE_'],
  server: {
    port: 5173,
    host: true,
  },
});
