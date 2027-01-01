import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import * as avatar from './api/avatar.js'
import * as digest from './api/digest.js'
import * as photos from './api/photos.js'
import * as push from './api/push.js'
import * as unsubscribe from './api/unsubscribe.js'

// Vercel runs api/ in production; this runs the same functions in `npm run dev`.
const devApi = {
  name: 'dev-api',
  configureServer(server) {
    const env = loadEnv(server.config.mode, server.config.root, ['VITE_', 'R2_', 'SMTP_', 'MAIL_', 'CRON_', 'SITE_', 'VAPID_'])
    for (const [name, value] of Object.entries(env)) process.env[name] ??= value
    for (const [path, handlers] of Object.entries({ avatar, digest, photos, push, unsubscribe })) {
      server.middlewares.use(`/api/${path}`, async (req, res) => {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const response = handlers[req.method]
          ? await handlers[req.method](
              new Request(new URL(req.originalUrl, 'http://localhost'), {
                method: req.method,
                headers: { authorization: req.headers.authorization ?? '' },
                body: req.method === 'GET' ? undefined : Buffer.concat(chunks),
              }),
            )
          : new Response(null, { status: 405 })
        res.writeHead(response.status, Object.fromEntries(response.headers))
        res.end(await response.text())
      })
    }
  },
}

export default defineConfig({
  plugins: [react(), devApi],
})
