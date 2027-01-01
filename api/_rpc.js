// Calls a database function without a signed-in user.
export async function rpc(name, args) {
  const response = await fetch(`${process.env.VITE_SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: process.env.VITE_SUPABASE_ANON_KEY, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  })
  if (!response.ok) throw new Error(`${name} failed (${response.status})`)
  return response.status === 204 ? null : response.json()
}
