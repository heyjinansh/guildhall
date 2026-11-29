import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { workforceApi } from './server/workforceApi';

export default defineConfig({
  plugins: [react(), workforceApi()],
  server: { port: 5173 },
});
