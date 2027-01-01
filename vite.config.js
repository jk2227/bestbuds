import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { POST as googlePhoto } from './api/google-photo.js'

// Vercel runs api/ in production; this runs the same function in `npm run dev`.
const devApi = {
  name: 'dev-api',
  configureServer(server) {
    server.middlewares.use('/api/google-photo', async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const response =
        req.method === 'POST'
          ? await googlePhoto(
              new Request('http://localhost/api/google-photo', {
                method: 'POST',
                headers: { authorization: req.headers.authorization ?? '' },
                body: Buffer.concat(chunks),
              }),
            )
          : new Response(null, { status: 405 })
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    })
  },
}

export default defineConfig({
  plugins: [react(), devApi],
})
