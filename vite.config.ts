import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { conductorApi } from './server/conductor/plugin';
import { workforceApi } from './server/workforceApi';
import { apiGuard } from './server/guard';

export default defineConfig({
  plugins: [react(), apiGuard(), workforceApi(), conductorApi()],
  server: {
    port: 5173,
    // No cross-origin access: other websites must not read Guildhall's pages or API.
    cors: false,
    // workforce/ is served live by the conductor (/api/workforce); don't full-reload on edits.
    watch: { ignored: ['**/workforce/**', '**/.guildhall/**'] },
  },
});
