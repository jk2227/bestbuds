import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { POST as photos } from './api/photos.js'

// Vercel runs api/ in production; this runs the same function in `npm run dev`.
const devApi = {
  name: 'dev-api',
  configureServer(server) {
    const env = loadEnv(server.config.mode, server.config.root, ['VITE_', 'R2_'])
    for (const [name, value] of Object.entries(env)) process.env[name] ??= value
    server.middlewares.use('/api/photos', async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const response =
        req.method === 'POST'
          ? await photos(
              new Request('http://localhost/api/photos', {
                method: 'POST',
                headers: { authorization: req.headers.authorization ?? '' },
                body: Buffer.concat(chunks),
              }),
            )
          : new Response(null, { status: 405 })
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(await response.text())
    })
  },
}

export default defineConfig({
  plugins: [react(), devApi],
})
