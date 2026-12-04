import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const visualMode=process.env.OCEAN_BROWSER_VISUAL_TEST==='1';
export default defineConfig({
 testDir:'.',
 testMatch:visualMode?['production-visual.spec.mjs','oauth-visual.spec.mjs']:process.env.OCEAN_BROWSER_GATEWAY_TEST==='1'?'gateway-browser.spec.mjs':'primitive-browser.spec.mjs',
 timeout:visualMode?180_000:60_000,
 workers:1,
 retries:0,
 reporter:'list',
 outputDir:process.env.ENGINEERING_BROWSER_OUTPUT||path.join(root,'reports/engineering/browser'),
 use:{viewport:{width:1280,height:800},reducedMotion:'reduce',trace:process.env.OCEAN_BROWSER_GATEWAY_TEST==='1'?'off':'retain-on-failure'},
 webServer:[
  ...(visualMode?[{command:'node scripts/engineering/browser/visual-data-server.mjs',url:'http://127.0.0.1:5193/health',cwd:root,reuseExistingServer:false,timeout:15000}]:[]),
  {command:'pnpm --filter web exec next dev --webpack --hostname 127.0.0.1 --port 5191',url:'http://127.0.0.1:5191/engineering-ui-fixture',cwd:root,reuseExistingServer:false,timeout:180_000},
  {command:'pnpm --filter ocean-desktop exec vite --config engineering-ui-vite.config.mts',url:'http://127.0.0.1:5192/engineering-ui-fixture/',cwd:root,reuseExistingServer:false,timeout:120_000}
 ]
});
