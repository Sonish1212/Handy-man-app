import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The admin page reads the same Supabase URL and publishable key as the
// phone apps, from handyman-mobile/.env.local (never committed).
export default defineConfig({
  plugins: [react()],
  envDir: '..',
  envPrefix: ['VITE_', 'EXPO_PUBLIC_'],
  server: { port: 5180, strictPort: true },
  preview: { port: 5180, strictPort: true },
});
