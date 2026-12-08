/**
 * vite-plugin-seo-pages.ts — gera as páginas de produto e categoria DURANTE o build.
 *
 * POR QUE AQUI E NÃO COMO ARQUIVO NO REPOSITÓRIO
 * A primeira tentativa gerou 1.088 HTMLs em public/ e os versionou. O volume
 * estourou o tempo da validação do Skip (setup, staticAnalysis e build voltavam
 * "operation aborted due to timeout") e nada era publicado: o site continuava no
 * build antigo. Aqui os arquivos nascem dentro de dist/ no momento do build,
 * portanto o mesmo resultado chega ao servidor sem pesar no repositório.
 *
 * DE ONDE VEM O DADO
 * 1. `work/seo/catalogo-seo.json` — cópia do catálogo (id, nome, descrição curta,
 *    imagem, marca, categoria). É o caminho normal: o build não depende de rede
 *    e nunca falha por causa do banco.
 * 2. Se o arquivo não existir, tenta o PostgREST público. Se também falhar,
 *    o build segue SEM as páginas extras — nunca quebra o site por causa de SEO.
 *
 * O QUE CADA PÁGINA LEVA
 * title, description, canonical, og:*, twitter:* e JSON-LD (Product /
 * CollectionPage), mais o mesmo bundle do app. O React sobrescreve o conteúdo ao
 * montar, então a página continua funcionando como SPA — mas o Google e o
 * WhatsApp, que não executam JavaScript, já recebem tudo no HTML.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

const SITE = 'https://www.mywayvideo.com'
const SUFIXO = 'My Way Video'
const DESCRICAO_PADRAO =
  'Especialista em produtos, soluções e projetos de audiovisual profissional. ' +
  'Câmeras, lentes, switchers e infraestrutura de broadcast com entrega no Brasil.'

const SUPABASE = 'https://ymlkyspcznrrmlktudxx.supabase.co'
const CHAVE_ANON =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InltbGt5c3Bjem5ycm1sa3R1ZHh4Iiwicm9sZSI6ImFub24i' +
  'LCJpYXQiOjE3ODE4NzY4NTUsImV4cCI6MjA5NzQ1Mjg1NX0.' +
  'd88Y0xNeUXVYaNXmY53g4QYLpikvZHtnIA5GeINgI68'

const EXCLUIR_ROBOTS = [
  '/admin',
  '/dashboard',
  '/dashboard-admin',
  '/cart',
  '/checkout',
  '/favorites',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/migration-setup',
  '/ncm-demo',
  '/search',
  '/search-results',
]

type Produto = {
  id: string
  name: string
  img?: string | null
  d?: string | null
  t?: string | null
  m?: string | null
  c?: string | null
  s?: string | null
}
type Categoria = { id: string; n: string; d?: string | null; q?: number }

/** texto de uma linha, sem HTML, cortado em palavra inteira */
function limpar(texto?: string | null, limite?: number): string {
  if (!texto) return ''
  let t = String(texto)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (limite && t.length > limite) {
    t = t.slice(0, limite)
    const espaco = t.lastIndexOf(' ')
    if (espaco > 20) t = t.slice(0, espaco)
    t = t.replace(/[,;.\-\s]+$/, '') + '…'
  }
  return t
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function descricaoProduto(p: Produto): string {
  const partes: string[] = []
  const d = limpar(p.d, 110)
  if (d) partes.push(d)
  if (p.m) partes.push(limpar(p.m, 40))
  if (p.c) partes.push(limpar(p.c, 40))
  let texto = partes.filter(Boolean).join(' · ')
  if (texto.length < 60) {
    const t = limpar(p.t, 90)
    if (t) texto = texto ? `${texto} · ${t}` : t
  }
  if (texto.length < 40) {
    texto = `${limpar(p.name, 110)} na My Way Video, audiovisual profissional com entrega no Brasil.`
  }
  return texto
}

function htmlPagina(
  titulo: string,
  descricao: string,
  url: string,
  imagem: string,
  jsonld?: Record<string, unknown>,
): string {
  const ld = jsonld
    ? `\n    <script type="application/ld+json">${JSON.stringify(jsonld).replace(/<\//g, '<\\/')}</script>`
    : ''
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${esc(titulo)}</title>
    <meta name="description" content="${esc(descricao)}" />
    <link rel="canonical" href="${url}" />

    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="${SUFIXO}" />
    <meta property="og:title" content="${esc(titulo)}" />
    <meta property="og:description" content="${esc(descricao)}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:image" content="${esc(imagem)}" />
    <meta property="og:image:alt" content="${esc(titulo)}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="1200" />

    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(titulo)}" />
    <meta name="twitter:description" content="${esc(descricao)}" />
    <meta name="twitter:image" content="${esc(imagem)}" />

    <link rel="icon" href="/favicon.ico" />
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-X9L69KGD27"></script>
    <script>
      window.dataLayer = window.dataLayer || []
      function gtag() {
        dataLayer.push(arguments)
      }
      gtag('js', new Date())
      gtag('config', 'G-X9L69KGD27')
    </script>${ld}
  </head>

  <body>
    <div id="root"></div>
    <!-- @skip-protected: Do not remove. Required for app features. -->
    <script src="https://goskip.dev/skip.js"></script>
    <!-- @skip-protected: Do not remove. App entrypoint. -->
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`
}

function gravar(arquivo: string, conteudo: string) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true })
  fs.writeFileSync(arquivo, conteudo, 'utf8')
}

async function carregarCatalogo(raiz: string): Promise<{
  produtos: Produto[]
  categorias: Categoria[]
  origem: string
}> {
  const local = path.join(raiz, 'work', 'seo', 'catalogo-seo.json')
  if (fs.existsSync(local)) {
    const bruto = JSON.parse(fs.readFileSync(local, 'utf8'))
    return {
      produtos: bruto.produtos || [],
      categorias: bruto.categorias || [],
      origem: 'arquivo local',
    }
  }

  // caminho de emergência: o mesmo PostgREST que o site usa
  const cab = {
    apikey: CHAVE_ANON,
    Authorization: `Bearer ${CHAVE_ANON}`,
    Accept: 'application/json',
  }
  const buscar = async (recurso: string, select: string) => {
    const itens: any[] = []
    for (let inicio = 0; ; inicio += 500) {
      const url =
        `${SUPABASE}/rest/v1/${recurso}?select=${encodeURIComponent(select)}` +
        `&limit=500&offset=${inicio}&order=name.asc`
      const r = await fetch(url, { headers: cab })
      if (!r.ok) throw new Error(`PostgREST ${r.status}`)
      const bloco = (await r.json()) as any[]
      itens.push(...bloco)
      if (bloco.length < 500) break
    }
    return itens
  }

  const brutos = await buscar(
    'products',
    'id,name,image_url,description,technical_info,sku,manufacturer:manufacturers(name),category:categories(name)',
  )
  const produtos: Produto[] = brutos
    .filter((p) => !p.is_discontinued)
    .map((p) => ({
      id: p.id,
      name: p.name,
      img: p.image_url,
      d: limpar(p.description, 160),
      t: limpar(p.technical_info, 140),
      m: p.manufacturer?.name || '',
      c: p.category?.name || '',
      s: p.sku || '',
    }))
  const cats = await buscar('categories', 'id,name,description')
  const contagem: Record<string, number> = {}
  for (const p of produtos) if (p.c) contagem[p.c] = (contagem[p.c] || 0) + 1
  const categorias: Categoria[] = cats.map((c) => ({
    id: c.id,
    n: c.name,
    d: limpar(c.description, 150),
    q: contagem[c.name] || 0,
  }))
  return { produtos, categorias, origem: 'PostgREST' }
}

export function seoPages(): Plugin {
  let raiz = process.cwd()
  let saida = 'dist'

  return {
    name: 'seo-pages',
    apply: 'build',
    configResolved(config) {
      raiz = config.root
      saida = config.build.outDir
    },
    async closeBundle() {
      const destino = path.isAbsolute(saida) ? saida : path.join(raiz, saida)
      let catalogo
      try {
        catalogo = await carregarCatalogo(raiz)
      } catch (e) {
        // SEO nunca derruba o build: sem catálogo, o site publica como antes.
        console.warn(`[seo-pages] catálogo indisponível, páginas não geradas: ${e}`)
        return
      }

      const { produtos, categorias, origem } = catalogo
      if (produtos.length === 0) {
        console.warn('[seo-pages] catálogo vazio, nada gerado')
        return
      }

      const urls: { loc: string; freq: string; pri: string }[] = []
      let semImagem = 0

      for (const p of produtos) {
        const nome = limpar(p.name)
        let titulo = `${nome} | ${SUFIXO}`
        if (titulo.length > 62) titulo = `${limpar(p.name, 46)} | ${SUFIXO}`
        const descricao = descricaoProduto(p)
        const url = `${SITE}/product/${p.id}`
        const imagem = p.img || `${SITE}/og-image.png`
        if (!p.img) semImagem++

        const ld: Record<string, unknown> = {
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: limpar(p.name, 200),
          url,
          image: imagem,
        }
        if (p.d) ld.description = limpar(p.d, 400)
        if (p.s) ld.sku = p.s
        if (p.m) ld.brand = { '@type': 'Brand', name: p.m }
        if (p.c) ld.category = p.c

        gravar(
          path.join(destino, 'product', p.id, 'index.html'),
          htmlPagina(titulo, descricao, url, imagem, ld),
        )
        urls.push({ loc: url, freq: 'weekly', pri: '0.8' })
      }

      for (const c of categorias) {
        const nome = limpar(c.n)
        let titulo = `${nome} — equipamentos e soluções | ${SUFIXO}`
        if (titulo.length > 62) titulo = `${limpar(c.n, 46)} | ${SUFIXO}`
        const descricao =
          (c.d && limpar(c.d, 155)) ||
          `${limpar(c.n)}: ${c.q ?? 0} itens de audiovisual profissional com entrega no Brasil e retirada em Miami.`
        const url = `${SITE}/categoria/${c.id}`
        const imagem = `${SITE}/og-image.png`
        gravar(
          path.join(destino, 'categoria', c.id, 'index.html'),
          htmlPagina(titulo, descricao, url, imagem, {
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: limpar(c.n),
            url,
          }),
        )
        urls.push({ loc: url, freq: 'weekly', pri: '0.6' })
      }

      for (const [rota, pri] of [
        ['', '1.0'],
        ['/terms-of-service', '0.3'],
        ['/privacy-policy', '0.3'],
        ['/refund-policy', '0.3'],
        ['/shipping-policy', '0.3'],
      ] as [string, string][]) {
        urls.push({ loc: SITE + rota, freq: 'monthly', pri })
      }

      const sitemap = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        ...urls.map(
          (u) =>
            `  <url><loc>${u.loc}</loc><changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`,
        ),
        '</urlset>',
        '',
      ].join('\n')
      gravar(path.join(destino, 'sitemap.xml'), sitemap)

      const robots = [
        'User-agent: *',
        'Allow: /',
        ...EXCLUIR_ROBOTS.map((r) => `Disallow: ${r}`),
        '',
        `Sitemap: ${SITE}/sitemap.xml`,
        '',
      ].join('\n')
      gravar(path.join(destino, 'robots.txt'), robots)

      // home também ganha canonical próprio: hoje o Google a trata como duplicata
      const home = path.join(destino, 'index.html')
      if (fs.existsSync(home)) {
        let h = fs.readFileSync(home, 'utf8')
        if (!h.includes('rel="canonical"')) {
          h = h.replace(
            '</head>',
            `  <link rel="canonical" href="${SITE}/" />\n    <meta property="og:url" content="${SITE}/" />\n    <meta name="twitter:card" content="summary_large_image" />\n  </head>`,
          )
          fs.writeFileSync(home, h, 'utf8')
        }
      }

      console.log(
        `[seo-pages] ${produtos.length} produtos + ${categorias.length} categorias via ${origem}; ` +
          `${semImagem} sem foto própria usam /og-image.png`,
      )
    },
  }
}

export default seoPages
