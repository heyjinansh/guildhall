import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { conductorApi } from './server/conductor/plugin';
import { workforceApi } from './server/workforceApi';

export default defineConfig({
  plugins: [react(), workforceApi(), conductorApi()],
  server: { port: 5173 },
});
