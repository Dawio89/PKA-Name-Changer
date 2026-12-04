const pending = new Map()
const scope = new URL(self.registration.scope)

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('message', event => {
  const { id, file } = event.data ?? {}
  if (!event.ports[0] || !/^[0-9a-f-]{36}$/.test(id) || !(file instanceof File) ||
      !/\.(pka|zip)$/i.test(file.name)) return

  const now = Date.now()
  for (const [key, record] of pending) {
    if (record.expires <= now) pending.delete(key)
  }
  if (pending.size >= 24) {
    event.ports[0].postMessage(false)
    return
  }
  pending.set(id, { file, expires: now + 30_000 })
  event.ports[0].postMessage(true)
})

function downloadResponse(request) {
  const url = new URL(request.url)
  const id = url.searchParams.get('id')
  const record = pending.get(id)
  pending.delete(id)
  if (!record || record.expires <= Date.now()) {
    return new Response('This download expired. Select Download again.', { status: 404 })
  }

  const file = record.file
  const safeAscii = file.name.replace(/[^\x20-\x7e]|["\\]/g, '_')
  const encodedName = encodeURIComponent(file.name).replace(/['()*]/g, character =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase()
  )
  return new Response(file, {
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodedName}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method === 'GET' && url.origin === scope.origin &&
      /^__download\/activity\.(pka|zip)$/.test(url.pathname.slice(scope.pathname.length)) &&
      url.pathname.startsWith(scope.pathname)) {
    event.respondWith(downloadResponse(event.request))
  }
})
