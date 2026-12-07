// Teste de viabilidade: o hosting respeita _worker.js / _redirects (Pages Functions)?
// Se sim, servimos HTML com meta tags dinamicas por rota, sem prerender de 1.100 arquivos.
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === '/worker-probe') {
      return new Response('WORKER-VIVO-67890', {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    }
    return env.ASSETS.fetch(request)
  },
}
