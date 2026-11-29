import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { conductorApi } from './server/conductor/plugin';
import { workforceApi } from './server/workforceApi';

export default defineConfig({
  plugins: [react(), workforceApi(), conductorApi()],
  server: {
    port: 5173,
    // workforce/ is served live by the conductor (/api/workforce); don't full-reload on edits.
    watch: { ignored: ['**/workforce/**', '**/.guildhall/**'] },
  },
});
