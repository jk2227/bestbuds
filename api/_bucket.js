// Shared by the functions in this folder. The underscore keeps Vercel from
// serving this file itself.
import { AwsV4Signer } from 'aws4fetch'

export const HOUR = 3600
export const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export const isUuid = (value) =>
  typeof value === 'string' && new RegExp(`^${UUID}$`).test(value)

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

// Links stay the same for an hour so browsers can cache what they point to.
export const thisHour = () => new Date(Math.floor(Date.now() / (HOUR * 1000)) * HOUR * 1000)

// Supabase, always as the caller ------------------------------------------------

export async function supabase(path, authorization, { method, headers } = {}) {
  const response = await fetch(process.env.VITE_SUPABASE_URL + path, {
    method,
    headers: { authorization, apikey: process.env.VITE_SUPABASE_ANON_KEY, ...headers },
  })
  if (response.status === 401 || response.status === 403) throw new HttpError(401, 'Not signed in')
  if (!response.ok) throw new Error(`Supabase ${response.status}`)
  return response.json()
}

export async function getUserId(authorization) {
  const { id } = await supabase('/auth/v1/user', authorization)
  if (!isUuid(id)) throw new HttpError(401, 'Not signed in')
  return id
}

// Bucket --------------------------------------------------------------------------

export async function presign(method, key, { expires, at = new Date(), headers = {}, query = {} }) {
  const url = new URL(`${process.env.R2_ENDPOINT}/${process.env.R2_BUCKET}/${key}`)
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
  url.searchParams.set('X-Amz-Expires', expires)
  const signer = new AwsV4Signer({
    method,
    url: url.href,
    headers,
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    service: 's3',
    region: 'auto',
    datetime: at.toISOString().replace(/[:-]|\.\d{3}/g, ''),
    signQuery: true,
    allHeaders: true,
  })
  return (await signer.sign()).url.href
}

async function bucket(method, key, query) {
  const response = await fetch(await presign(method, key, { expires: 60, query }), { method })
  if (!response.ok) throw new Error(`Photo bucket ${method} ${response.status}`)
  return response.text()
}

export const remove = (key) => bucket('DELETE', key)

export async function list(folder, { limit = 1000, after } = {}) {
  const xml = await bucket('GET', '', {
    'list-type': '2',
    'max-keys': String(limit),
    prefix: `${folder}/`,
    ...(after && { 'continuation-token': after }),
  })
  const objects = [...xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)].map(([, item]) => ({
    key: /<Key>(.*?)<\/Key>/.exec(item)[1],
    size: Number(/<Size>(\d+)<\/Size>/.exec(item)[1]),
  }))
  return { objects, next: /<NextContinuationToken>(.*?)<\/NextContinuationToken>/.exec(xml)?.[1] }
}

export async function storedBytes(folder) {
  let total = 0
  let after
  do {
    const page = await list(folder, { after })
    total += page.objects.reduce((sum, o) => sum + o.size, 0)
    after = page.next
  } while (after)
  return total
}
