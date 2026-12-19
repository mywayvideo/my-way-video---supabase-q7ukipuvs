/**
 * vite-plugin-seo-pages.ts — gera as páginas de produto e categoria DURANTE o build.
 *
 * COMO FUNCIONA
 * Roda em `closeBundle`, depois de o Vite escrever `dist/index.html` com os nomes
 * REAIS do bundle (que têm hash e mudam a cada build). Para cada produto e
 * categoria, copia esse `dist/index.html` e troca apenas as meta tags do <head>:
 * título, descrição, canonical, og:*, twitter:* e JSON-LD.
 *
 * ⚠ CORREÇÃO IMPORTANTE (08/12/2026)
 * A primeira versão montava o HTML do zero e carregava `/src/main.tsx`. Em
 * produção esse caminho NÃO existe (o arquivo é o entrypoint do TypeScript, não
 * um arquivo servido), então a página chegava com as meta tags certas e o app
 * nunca montava: o <div id="root"> ficava vazio e o visitante via página em
 * branco. Verificado no navegador: rootChildren = 0. Agora o template é o próprio
 * dist/index.html, que já traz o bundle correto — a página sempre renderiza.
 *
 * DE ONDE VEM O DADO
 * `GET /rest/v1/products` no PostgREST público (mesma chave anon que o site usa
 * no navegador), com `is_discontinued=not.is.true`. Se a rede falhar, o build
 * segue SEM as páginas extras: SEO nunca derruba o site.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

const SITE = 'https://www.mywayvideo.com'
const SUFIXO = 'My Way Video'

const SUPABASE = 'https://ymlkyspcznrrmlktudxx.supabase.co'
const CHAVE_ANON =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InltbGt5c3Bjem5ycm1sa3R1ZHh4Iiwicm9sZSI6ImFub24i' +
  'LCJpYXQiOjE3ODE4NzY4NTUsImV4cCI6MjA5NzQ1Mjg1NX0.' +
  'd88Y0xNeUXVYaNXmY53g4QYLpikvZHtnIA5GeINgI68'

// Rotas de uso interno: saem com noindex no HTML servido.
//
// ESCOPO COMPLETO (11/12/2026): a primeira lista tinha só as 14 rotas do
// robots.txt e deixava de fora tudo o que vive DEPOIS delas — as 31 telas de
// /admin/*, /products/new, /products/edit e /checkout/success. Medido no ar:
// /admin/dashboard, /admin/products, /admin/metrics e /products/new devolviam
// 200 com o HTML da home, title da home e canonical da home. /products/* nem
// estava no robots.txt, então era duplicata da home sem nenhuma proteção.
// O host não tem fallback de SPA: caminho sem arquivo próprio recebe a home,
// e é por isso que a lista precisa ser explícita, rota por rota.
const EXCLUIR_ROBOTS = [
  '/admin',
  '/admin/ai',
  '/admin/ai-providers',
  '/admin/ai-settings',
  '/admin/avpro-keywords',
  '/admin/bh-update',
  '/admin/catalog',
  '/admin/categories',
  '/admin/checkout-assistido',
  '/admin/compatibility-review',
  '/admin/customers',
  '/admin/dashboard',
  '/admin/discounts',
  '/admin/import-review',
  '/admin/metrics',
  '/admin/nab-hub',
  '/admin/ncm-support',
  '/admin/orders',
  '/admin/payment-config',
  '/admin/price-checks',
  '/admin/pricing',
  '/admin/product-cache',
  '/admin/products',
  '/admin/profile',
  '/admin/related-review',
  '/admin/related-rules',
  '/admin/scansource',
  '/admin/search-test',
  '/admin/settings',
  '/admin/shipping-config',
  '/admin/sku-standardization',
  '/dashboard',
  '/dashboard-admin',
  '/products',
  '/products/new',
  '/products/edit',
  '/cart',
  '/checkout',
  '/checkout/success',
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

// Rotas de /products e /admin que levam parâmetro no fim (/:id). O arquivo
// gerado cobre o prefixo, não o id; elas continuam protegidas pelo robots.txt
// e, no caso de /admin/*, pelo ProtectedRoute.
const PREFIXOS_PROTEGIDOS = ['/admin', '/products', '/dashboard']

type Produto = {
  id: string
  name: string
  img?: string | null
  d?: string | null
  t?: string | null
  m?: string | null
  c?: string | null
  s?: string | null
  w?: number | null
  dim?: string | null
  ncm?: string | null
}
type Categoria = { id: string; n: string; d?: string | null; q?: number }

/** texto de uma linha, sem HTML e sem markdown, cortado em palavra inteira */
function limpar(texto?: string | null, limite?: number): string {
  if (!texto) return ''
  let t = String(texto)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\|/g, ' ')
    .replace(/[*_`#]+/g, '')
    // linhas que são só separador de tabela (---|---)
    .replace(/-{3,}/g, ' ')
    .replace(/especifica\S*\s+detalhes/gi, ' ')
    .replace(/\s+([.,])/g, '$1')
    .replace(/\.{2,}/g, '.')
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

function jsonldTag(obj: Record<string, unknown>): string {
  return `<script type="application/ld+json">${JSON.stringify(obj).replace(/<\//g, '<\\/')}</script>`
}

/**
 * Dimensões em dado estruturado.
 *
 * POR QUE (12/12/2026, ordem do Patrick em klvlvza22lobs7e): peso, dimensões e
 * NCM já aparecem na ficha técnica da página e NADA muda no visual — o que ele
 * pediu é que esses mesmos valores entrem no JSON-LD (Schema.org Product), em
 * correspondência absoluta com o que o visitante lê.
 *
 * O banco guarda peso em LIBRAS e dimensões em POLEGADAS, que é como a ficha
 * exibe por padrão (alternador IMP). A string de dimensão às vezes já traz a
 * unidade ("… mm", "… in", com aspas); nesse caso a unidade vem dela, senão é
 * polegada. Formato fora de NxNxN ("N/A", "Not specified", um número só) não
 * vira dado estruturado — inventar medida é pior que não ter.
 */
function medidas(dim?: string | null): { l: number; w: number; h: number; u: string } | null {
  if (!dim) return null
  const texto = String(dim).trim()
  if (!texto || /not\s*spec|n\/?a|sob consulta|indispon/i.test(texto)) return null
  const numeros = texto.match(/\d+(?:[.,]\d+)?/g)
  if (!numeros || numeros.length !== 3) return null
  const [l, w, h] = numeros.map((n) => parseFloat(n.replace(',', '.')))
  if (![l, w, h].every((v) => isFinite(v) && v > 0 && v < 1000)) return null
  const unidade = /mm/i.test(texto) ? 'MMT' : 'INH'
  return { l, w, h, u: unidade }
}

/** NCM com a mesma máscara da ficha (####.##.##) */
function ncmFormatado(ncm?: string | null): string {
  if (!ncm) return ''
  const d = String(ncm).replace(/\D/g, '')
  if (d.length !== 8) return ''
  return `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6, 8)}`
}

/** peso em libras, como a ficha exibe */
function pesoLibras(w?: number | null): number | null {
  const n = Number(w)
  if (!isFinite(n) || n <= 0 || n > 5000) return null
  return Math.round(n * 100) / 100
}

/**
 * Monta a página a partir do index.html JÁ CONSTRUÍDO.
 * Preserva todos os <script> (bundle com hash, skip.js, gtag) e troca só o head SEO.
 */
function paginaDoBase(
  base: string,
  titulo: string,
  descricao: string,
  url: string,
  imagem: string,
  jsonld?: Record<string, unknown>,
): string {
  let html = base

  // título
  if (/<title>[\s\S]*?<\/title>/i.test(html)) {
    html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(titulo)}</title>`)
  } else {
    html = html.replace('</head>', `<title>${esc(titulo)}</title></head>`)
  }

  // descrição
  if (/<meta\s+name="description"[^>]*>/i.test(html)) {
    html = html.replace(
      /<meta\s+name="description"[^>]*>/i,
      `<meta name="description" content="${esc(descricao)}" />`,
    )
  }

  // remove o que o index.html trouxer de og/twitter/canonical, para não duplicar
  html = html
    .replace(/\s*<meta\s+property="og:[^"]*"[^>]*>/gi, '')
    .replace(/\s*<meta\s+name="twitter:[^"]*"[^>]*>/gi, '')
    .replace(/\s*<link\s+rel="canonical"[^>]*>/gi, '')

  const bloco = [
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${SUFIXO}" />`,
    `<meta property="og:title" content="${esc(titulo)}" />`,
    `<meta property="og:description" content="${esc(descricao)}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${esc(imagem)}" />`,
    `<meta property="og:image:alt" content="${esc(titulo)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(titulo)}" />`,
    `<meta name="twitter:description" content="${esc(descricao)}" />`,
    `<meta name="twitter:image" content="${esc(imagem)}" />`,
    jsonld ? jsonldTag(jsonld) : '',
  ]
    .filter(Boolean)
    .join('\n    ')

  return html.replace('</head>', `  ${bloco}\n  </head>`)
}

/**
 * Página que continua sendo o app (mesmo bundle) mas sai com noindex no HTML
 * servido — fechar no servidor o que o robots.txt só pede para não rastrear.
 *
 * POR QUE (medido em 10/12/2026): o host devolve a casca da home com 200 e
 * canonical para a home em QUALQUER caminho sem arquivo próprio — /cart,
 * /search?q=fx5, /login, /404. Para o Google isso não é "página bloqueada",
 * é duplicata da home, e /search?q= cria endereços infinitos que consomem o
 * rastreamento que deveria ir aos 1.064 produtos. O robots.txt já pede
 * Disallow nessas rotas, mas Disallow impede rastrear, não impede indexar.
 */
function paginaNoindex(base: string, titulo: string, url: string, imagem: string): string {
  const html = paginaDoBase(
    base,
    titulo,
    'Página de uso interno do site My Way Video.',
    url,
    imagem,
  )
  return html.replace('</head>', '  <meta name="robots" content="noindex, nofollow" />\n  </head>')
}

function gravar(arquivo: string, conteudo: string) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true })
  fs.writeFileSync(arquivo, conteudo, 'utf8')
}

async function carregarCatalogo(): Promise<{
  produtos: Produto[]
  categorias: Categoria[]
}> {
  const cab = {
    apikey: CHAVE_ANON,
    Authorization: `Bearer ${CHAVE_ANON}`,
    Accept: 'application/json',
  }
  const buscar = async (recurso: string, select: string, filtro: string) => {
    const itens: any[] = []
    for (let inicio = 0; ; inicio += 500) {
      const url =
        `${SUPABASE}/rest/v1/${recurso}?select=${encodeURIComponent(select)}` +
        `&limit=500&offset=${inicio}&order=name.asc` +
        (filtro ? `&${filtro}` : '')
      const r = await fetch(url, { headers: cab })
      if (!r.ok) throw new Error(`PostgREST ${r.status} em ${recurso}`)
      const bloco = (await r.json()) as any[]
      itens.push(...bloco)
      if (bloco.length < 500) break
    }
    return itens
  }

  const brutos = await buscar(
    'products',
    'id,name,image_url,description,technical_info,sku,weight,dimensions,ncm,manufacturer:manufacturers(name),category:categories(name)',
    'is_discontinued=not.is.true',
  )
  const produtos: Produto[] = brutos.map((p) => ({
    id: p.id,
    name: p.name,
    img: p.image_url,
    d: p.description,
    t: p.technical_info,
    m: p.manufacturer?.name || '',
    c: p.category?.name || '',
    s: p.sku || '',
    w: p.weight,
    dim: p.dimensions,
    ncm: p.ncm,
  }))
  const cats = await buscar('categories', 'id,name,description', '')
  const contagem: Record<string, number> = {}
  for (const p of produtos) if (p.c) contagem[p.c] = (contagem[p.c] || 0) + 1
  const categorias: Categoria[] = cats.map((c) => ({
    id: c.id,
    n: c.name,
    d: c.description,
    q: contagem[c.name] || 0,
  }))
  return { produtos, categorias }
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
      const baseArquivo = path.join(destino, 'index.html')
      if (!fs.existsSync(baseArquivo)) {
        console.warn('[seo-pages] dist/index.html não encontrado, nada gerado')
        return
      }
      // o template é o index já construído: traz o bundle com hash correto
      const base = fs.readFileSync(baseArquivo, 'utf8')
      if (!/\/assets\/index-[^"]+\.js/.test(base)) {
        console.warn('[seo-pages] index.html sem bundle /assets, geração cancelada por segurança')
        return
      }

      let catalogo
      try {
        catalogo = await carregarCatalogo()
      } catch (e) {
        console.warn(`[seo-pages] catálogo indisponível, páginas não geradas: ${e}`)
        return
      }
      const { produtos, categorias } = catalogo
      if (produtos.length === 0) {
        console.warn('[seo-pages] catálogo vazio, nada gerado')
        return
      }

      const urls: { loc: string; freq: string; pri: string }[] = []
      let semImagem = 0

      for (const p of produtos) {
        const nome = limpar(p.name)
        // título: não corta o nome do produto. Se passar de 62, encurta só o
        // sufixo da marca, que é o menos informativo.
        let titulo = `${nome} | ${SUFIXO}`
        if (titulo.length > 62) titulo = `${nome} — ${SUFIXO}`
        if (titulo.length > 70) titulo = nome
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

        // peso, dimensões e NCM como dado estruturado (ordem do Patrick, 12/12/2026).
        // Mesmo valor que a ficha mostra: peso em libras, dimensões na unidade
        // que a string traz (polegada por padrão) e NCM com a máscara ####.##.##.
        const lb = pesoLibras(p.w)
        if (lb !== null) ld.weight = { '@type': 'QuantitativeValue', value: lb, unitCode: 'LBR' }

        const dim = medidas(p.dim)
        if (dim) {
          ld.width = { '@type': 'QuantitativeValue', value: dim.w, unitCode: dim.u }
          ld.depth = { '@type': 'QuantitativeValue', value: dim.l, unitCode: dim.u }
          ld.height = { '@type': 'QuantitativeValue', value: dim.h, unitCode: dim.u }
        }

        const ncm = ncmFormatado(p.ncm)
        if (ncm) {
          ld.additionalProperty = [
            { '@type': 'PropertyValue', name: 'NCM', value: ncm, propertyID: 'BR-NCM' },
          ]
        }

        gravar(
          path.join(destino, 'product', p.id, 'index.html'),
          paginaDoBase(base, titulo, descricao, url, imagem, ld),
        )
        urls.push({ loc: url, freq: 'weekly', pri: '0.8' })
      }

      for (const c of categorias) {
        const nome = limpar(c.n)
        let titulo = `${nome} — equipamentos e soluções | ${SUFIXO}`
        if (titulo.length > 62) titulo = `${nome} — ${SUFIXO}`
        if (titulo.length > 70) titulo = nome
        const descricao =
          limpar(c.d, 155) ||
          `${nome}: ${c.q ?? 0} itens de audiovisual profissional com entrega no Brasil e retirada em Miami.`
        const url = `${SITE}/categoria/${c.id}`
        const imagem = `${SITE}/og-image.png`
        gravar(
          path.join(destino, 'categoria', c.id, 'index.html'),
          paginaDoBase(base, titulo, descricao, url, imagem, {
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: nome,
            url,
          }),
        )
        urls.push({ loc: url, freq: 'weekly', pri: '0.6' })
      }

      // ---- páginas institucionais: cada URL do sitemap com HTML próprio ----
      // O sitemap já listava estas 4 rotas, mas nenhuma tinha arquivo: o host
      // devolvia a casca da home (200, title da home, canonical da home). Ou
      // seja, o sitemap apontava 4 duplicatas da home. Medido em 10/12/2026.
      const INSTITUCIONAIS: [string, string, string, string][] = [
        ['', '1.0', '', ''],
        [
          '/terms-of-service',
          '0.3',
          'Termos de Serviço | My Way Video',
          'Termos de Serviço do site e das compras na My Way Video.',
        ],
        [
          '/privacy-policy',
          '0.3',
          'Política de Privacidade | My Way Video',
          'Como a My Way Video trata os dados pessoais dos clientes e visitantes do site.',
        ],
        [
          '/refund-policy',
          '0.3',
          'Política de Reembolso | My Way Video',
          'Regras de reembolso, troca e devolução dos produtos vendidos pela My Way Video.',
        ],
        [
          '/shipping-policy',
          '0.3',
          'Política de Envio | My Way Video',
          'Prazos, modalidades e condições de envio dos produtos da My Way Video.',
        ],
      ]

      for (const [rota, pri, titulo, descricao] of INSTITUCIONAIS) {
        urls.push({ loc: SITE + rota, freq: 'monthly', pri })
        if (rota === '') continue // a home já é o dist/index.html
        gravar(
          path.join(destino, rota.replace(/^\//, ''), 'index.html'),
          paginaDoBase(base, titulo, descricao, SITE + rota, `${SITE}/og-image.png`, {
            '@context': 'https://schema.org',
            '@type': 'WebPage',
            name: titulo,
            url: SITE + rota,
          }),
        )
      }

      // ---- rotas que NÃO devem estar no índice: noindex servido pelo host ----
      let fechadas = 0
      for (const rota of EXCLUIR_ROBOTS) {
        gravar(
          path.join(destino, rota.replace(/^\//, ''), 'index.html'),
          paginaNoindex(base, `${SUFIXO} — página interna`, SITE + rota, `${SITE}/og-image.png`),
        )
        fechadas++
      }
      console.log(`[seo-pages] ${fechadas} rotas internas fechadas com noindex`)

      // ---- 404 próprio: se o host servir dist/404.html para caminho
      // inexistente, o visitante vê uma página de erro em vez da home, e o
      // robô lê noindex em vez de mais uma duplicata da home.
      const pagina404 = paginaNoindex(
        base,
        'Página não encontrada | ' + SUFIXO,
        SITE + '/404.html',
        SITE + '/og-image.png',
      )
      gravar(path.join(destino, '404.html'), pagina404)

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

      // robots.txt: cobre também os prefixos com parâmetro, que não têm
      // arquivo próprio (Disallow é por prefixo).
      const robots = [
        'User-agent: *',
        'Allow: /',
        ...PREFIXOS_PROTEGIDOS.map((r) => `Disallow: ${r}`),
        ...EXCLUIR_ROBOTS.map((r) => `Disallow: ${r}`),
        '',
        `Sitemap: ${SITE}/sitemap.xml`,
        '',
      ].join('\n')
      gravar(path.join(destino, 'robots.txt'), robots)

      console.log(
        `[seo-pages] ${produtos.length} produtos + ${categorias.length} categorias; ` +
          `${semImagem} sem foto própria usam /og-image.png`,
      )
    },
  }
}

/** descrição do produto: descrição real, marca e categoria, sem markdown */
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

export default seoPages
