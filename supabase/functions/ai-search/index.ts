import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, x-supabase-client-platform, apikey, content-type',
}

import { getActiveAgents, generateResponse, getLastProviderUsed } from '../_shared/intelligence.ts'
import { classifyIntent } from './intention.ts'
import {
  sanitizeInput,
  isInstitutionalQuery,
  checkKeywordRelevance,
  buildProductContext,
  mergeProductResults,
  extractEntities,
  removeStopWords,
  searchAllEntities,
  isTechnicalQuery,
  extractFilters,
  applyZoomFilter,
  detectComparison,
  generateFallbackTerms,
  isGenericSearch,
  filterAccessories,
  cleanPortugueseGenericWords,
  checkRecentProductsRelevance,
} from './search-utils.ts'
import {
  analyzeQueryTokens,
  applyUnifiedRelevanceFilter,
  balanceProductsByManufacturer,
} from './relevance-engine.ts'

const IMAGE_PROXY_URL = `${Deno.env.get('SUPABASE_URL')}/functions/v1/image-proxy`

function proxyExternalImageUrl(rawUrl: string): string {
  if (!rawUrl) return ''
  if (rawUrl.startsWith('https://wsrv.nl/')) return rawUrl
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return `https://wsrv.nl/?url=${encodeURIComponent(rawUrl)}&w=400&h=400&fit=inside`
  }
  return rawUrl
}

function normalizeProductName(name: string): string {
  if (!name) return ''
  return name
    .replace(/\s*\([^)]*\)\s*/g, '')
    .trim()
    .toLowerCase()
}

/**
 * Codecs pelos quais o modelo realmente escreve o produto no texto.
 *
 * O catálogo usa o nome comercial completo ("Sony FX3A Full-Frame Cinema
 * Camera"); a resposta usa o modelo ("Sony FX3A") ou só o código ("FX3A").
 * Sem esses codecs o fallback de imagem não acha nada e a foto não entra.
 *
 * Devolve, do mais para o menos específico: marca+modelo e modelo puro.
 */
function extractNameCodecs(name: string): string[] {
  if (!name) return []
  const out: string[] = []
  // token alfanumérico que tenha ao menos um dígito, ex.: FX3A, C50, BP-A60, ATEM4
  const tokens = name.match(/[A-Za-z][A-Za-z0-9-]*\\d[A-Za-z0-9-]*/g) || []
  const brandMatch = name.match(
    /^(Sony|Canon|Nikon|Panasonic|Blackmagic|DJI|Fujifilm|Sigma|Tamron|Zeiss|Rode|Sennheiser|Shure|Atomos|Aputure|Datavideo|E-Image|Laowa|SmallHD|Teradek|Hollyland|Godox)\\b/i,
  )
  const brand = brandMatch ? brandMatch[1] : ''
  for (const t of tokens) {
    const clean = t.replace(/-$/, '')
    if (clean.length < 2) continue
    if (brand) out.push(`${brand} ${clean}`)
    if (/\\d{2,}/.test(clean) || clean.length >= 3) out.push(clean)
  }
  // remove duplicados preservando a ordem e termos muito genéricos
  const seen = new Set<string>()
  return out.filter((t) => {
    const k = t.toLowerCase()
    if (seen.has(k) || k.length < 3) return false
    seen.add(k)
    return true
  })
}

function mergeWithMiProducts(catalogProducts: any[], miProducts: any[]): any[] {
  if (!miProducts || miProducts.length === 0) return catalogProducts
  const seenIds = new Set(catalogProducts.map((p: any) => p.id))
  const seenNames = new Set(
    catalogProducts.map((p: any) => normalizeProductName(p.name || '')).filter(Boolean),
  )
  const result = [...catalogProducts]
  for (const miP of miProducts) {
    const normName = normalizeProductName(miP.name || '')
    if (!seenIds.has(miP.id) && !seenNames.has(normName)) {
      seenIds.add(miP.id)
      if (normName) seenNames.add(normName)
      result.push(miP)
    }
  }
  return result
}

// ── Compatibilidades aprovadas (product_compatibilities) ──
// A página do produto já exibe esses vínculos (CompatibleAccessoriesSection),
// mas a busca de IA não consultava a tabela: com intent `accessory` o código
// só fazia products.slice(0,4) e o filtro por palavra do nome rodava apenas em
// query genérica. Resultado: "acessórios para Sony FX5" devolvia produtos Sony
// aleatórios. Este resolvedor troca a busca por palavra-chave pelos vínculos
// aprovados do produto citado na query.
const COMPAT_INTENT_RE =
  /acess[oó]ri|accessor|compat[ií]ve|compatib|controle[s]?\s+(?:para|do|da)|pe[cç]a[s]?\s+(?:para|do|da)/i

const COMPAT_GENERIC_WORDS = new Set([
  'acessorio',
  'acessorios',
  'acessório',
  'acessórios',
  'accessory',
  'accessories',
  'compativel',
  'compatíveis',
  'compatível',
  'compatibilidade',
  'compatibility',
  'controle',
  'controles',
  'peca',
  'pecas',
  'peça',
  'peças',
  'para',
  'pra',
  'pro',
  'do',
  'da',
  'dos',
  'das',
  'de',
  'o',
  'a',
  'os',
  'as',
  'um',
  'uma',
  'que',
  'qual',
  'quais',
  'tem',
  'ter',
  'the',
  'for',
  'with',
  'and',
  'of',
  'to',
  'camera',
  'câmera',
  'cameras',
  'câmeras',
  'produto',
  'produtos',
  'opcao',
  'opcoes',
  'opção',
  'opções',
  'melhores',
  'melhor',
  'quero',
  'preciso',
  'gostaria',
  'lista',
  'ver',
  'mostrar',
  'mostra',
  'existe',
  'existem',
  'todos',
  'todas',
])

function compatTokens(query: string): string[] {
  return (query || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.-]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((t) => t.length >= 2 && !COMPAT_GENERIC_WORDS.has(t))
}

async function findAnchorProductIds(supabase: any, query: string): Promise<string[]> {
  const tokens = compatTokens(query)
  if (tokens.length === 0) return []

  const byTokens = async (ts: string[]): Promise<string[]> => {
    let q = supabase.from('products').select('id').eq('is_discontinued', false).limit(8)
    for (const t of ts) q = q.ilike('name', `%${t}%`)
    const { data, error } = await q
    if (error || !data) return []
    return data.map((r: any) => r.id)
  }

  let ids = await byTokens(tokens)
  if (ids.length > 0) return ids

  // 2a tentativa: só os tokens que parecem código de modelo (têm dígito)
  const codes = tokens.filter((t) => /\d/.test(t))
  if (codes.length > 0) {
    ids = await byTokens(codes)
    if (ids.length > 0) return ids
  }

  // último recurso: o token mais específico (mais longo)
  if (tokens.length > 1) {
    const longest = [...tokens].sort((a, b) => b.length - a.length)[0]
    ids = await byTokens([longest])
  }
  return ids
}

async function resolveCompatProducts(
  supabase: any,
  query: string,
  currentProductId?: string | null,
  classificationIntent?: string | null,
): Promise<any[]> {
  const wantsAccessories =
    classificationIntent === 'accessory' ||
    classificationIntent === 'compatibility' ||
    COMPAT_INTENT_RE.test(query || '')
  if (!wantsAccessories) return []

  let anchorIds: string[] = currentProductId ? [currentProductId] : []
  if (anchorIds.length === 0) anchorIds = await findAnchorProductIds(supabase, query)
  if (anchorIds.length === 0) {
    console.log('[compat] nenhum produto-ancora encontrado na query')
    return []
  }

  const { data: rows, error } = await supabase
    .from('product_compatibilities')
    .select('accessory_id')
    .in('product_id', anchorIds)
    .eq('status', 'aprovado')

  if (error || !rows || rows.length === 0) {
    console.log(
      `[compat] sem vinculos aprovados para as ancoras ${anchorIds.join(',')} err=${error?.message || 'none'}`,
    )
    return []
  }

  const ids = [...new Set(rows.map((r: any) => r.accessory_id))].filter(Boolean)
  if (ids.length === 0) return []

  const { data: prods, error: fetchError } = await supabase
    .from('products')
    .select(
      'id, name, sku, category, description, technical_info, image_url, price_usd, price_brl, price_nationalized_sales, price_nationalized_currency, price_usa_rebate, weight, is_discontinued, is_accessory, manufacturer_id, manufacturers(name)',
    )
    .in('id', ids as string[])

  if (fetchError || !prods) {
    console.log('[compat] falha ao carregar produtos dos vinculos:', fetchError?.message)
    return []
  }

  const alive = prods.filter((p: any) => p.is_discontinued !== true)
  // `is_accessory` é confiável em parte do catálogo (URSA: 19 de 51 são
  // acessórios, o resto são lentes) e não é em outra (FX5: os 55 aprovados
  // estão com a flag false). Só restringe quando a flag distingue algo.
  const flagged = alive.filter((p: any) => p.is_accessory === true)
  const chosen = flagged.length > 0 ? flagged : alive

  chosen.sort((a: any, b: any) => (Number(a.price_usd) || 0) - (Number(b.price_usd) || 0))

  console.log(
    `[compat] ancoras=${anchorIds.length} aprovados=${ids.length} vivos=${alive.length} flag=${flagged.length} usados=${chosen.length}`,
  )
  return chosen
}

const OUT_OF_SCOPE_MESSAGE =
  'Desculpe, só posso responder perguntas relacionadas com o nosso catálogo de produtos e serviços.'

function logCascade(stage: string, type: string, matched: boolean, query: string, extra?: string) {
  const ts = new Date().toISOString()
  const extraStr = extra ? ` ${extra}` : ''
  console.log(
    `[cascata] Stage ${stage} executed type=${type} matched=${matched}${extraStr} ts=${ts} query="${query}"`,
  )
}

function removePunctuation(s: string): string {
  if (!s) return ''
  return s
    .replace(/[?!.,;:()"'\[\]{}@#$%*&+=/\\<>|~^]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function applyCustomStopWords(q: string, stopWords: string[]): string {
  if (!q || stopWords.length === 0) return q
  const words = q.split(/\s+/)
  const stopSet = new Set(stopWords.map((w) => w.trim().toLowerCase()))
  return words.filter((w) => !stopSet.has(w.toLowerCase())).join(' ')
}

// ── Sanitize: remove tags internas ──
function sanitizeInstitutional(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(/\[ai_knowledge\]\s*/gi, '')
    .replace(/\[company_info\]\s*/gi, '')
    .replace(/\[footer_about\]\s*/gi, '')
    .replace(/\[.*?\]\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

// ── Filter: retorna só o trecho relevante para a pergunta ──
function filterInstitutionalByQuery(raw: string, query: string): string {
  const cleaned = sanitizeInstitutional(raw)
  const q = query.toLowerCase()

  // Extrair seções do texto institucional
  const extractSection = (label: string, nextLabel?: string): string => {
    const idx = cleaned.indexOf(label)
    if (idx === -1) return ''
    const from = idx + label.length
    if (nextLabel) {
      const nextIdx = cleaned.indexOf(nextLabel, from)
      return nextIdx !== -1 ? cleaned.slice(from, nextIdx).trim() : cleaned.slice(from).trim()
    }
    return cleaned.slice(from).trim()
  }

  // Mapear seções conhecidas (em ordem de aparição no texto)
  const sections = {
    companyName: 'Company name:',
    address: 'Address:',
    phone: 'Phone/WhatsApp:',
    hours: 'Horário de funcionamento:',
    institutional: 'Texto Institucional:',
  }

  // 1) Se perguntou por telefone/contato
  if (/telefone|whatsapp|whats|phone|contato|ligar|falar|fone/i.test(q)) {
    const phoneSection = extractSection(sections.phone, sections.hours)
    const hoursSection = extractSection(sections.hours, sections.institutional)
    if (phoneSection) {
      let response = `📞 ${phoneSection}`
      // Opcional: inclui horário junto, pois telefone + horário andam juntos
      if (hoursSection) response += `\n🕐 ${hoursSection}`
      return response
    }
  }

  // 2) Se perguntou por horário
  if (/horário|horario|funcionamento|abre|fecha|aberto|hours|schedule|abrir/i.test(q)) {
    const hoursSection = extractSection(sections.hours, sections.institutional)
    const phoneSection = extractSection(sections.phone, sections.hours)
    if (hoursSection) {
      let response = `🕐 ${hoursSection}`
      if (phoneSection) response = `📞 ${phoneSection}\n🕐 ${hoursSection}`
      return response
    }
  }

  // 3) Se perguntou por endereço/local
  if (/endereço|endereco|local|onde fica|address|located|sede|fica/i.test(q)) {
    const addressSection = extractSection(sections.address, sections.phone)
    const companySection = extractSection(sections.companyName, sections.address)
    if (addressSection) {
      let response = `📍 ${addressSection}`
      if (companySection) response = `${companySection}\n📍 ${addressSection}`
      return response
    }
  }

  // 4) Se perguntou por entrega/frete/shipping
  if (/entrega|frete|shipping|delivery|envio|entregam|prazo/i.test(q)) {
    const instSection = extractSection(sections.institutional)
    // Dentro do texto institucional, procura por "entregamos" ou "envio"
    const deliveryMatch = instSection.match(/[^.]*?(entregamos|envio|shipping|delivery)[^.]*\./gi)
    if (deliveryMatch) {
      return deliveryMatch.join('\n')
    }
    // Fallback: retorna parágrafo institucional completo
    return instSection || cleaned
  }

  // 5) Fallback: pergunta institucional genérica → texto completo limpo
  return cleaned
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const url = new URL(req.url)
  const isClassifierRoute = url.pathname.endsWith('/classifier')

  try {
    let body: any = null
    try {
      body = await req.json()
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400,
      })
    }

    if (isClassifierRoute) {
      const classifierQuery = typeof body?.query === 'string' ? body.query : ''
      const currentProduct = body?.currentProduct || undefined
      const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
      const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
      const classifierSupabase = createClient(supabaseUrl, supabaseServiceKey)
      const result = await classifyIntent(classifierQuery, classifierSupabase, currentProduct)
      return new Response(JSON.stringify(result), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      })
    }

    const originalQuery = sanitizeInput(body?.query || '')
    const session_id = typeof body?.session_id === 'string' ? body.session_id : null
    const lastReferencedProductId = body?.currentProductId || null
    const recentProductIds: string[] = Array.isArray(body?.recentProductIds)
      ? body.recentProductIds.filter((id: any) => typeof id === 'string')
      : []
    const productPagePrompt =
      typeof body?.productPagePrompt === 'string' ? body.productPagePrompt : null
    const execution_id = crypto.randomUUID()
    const isHPMode = !lastReferencedProductId
    let query = originalQuery

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    const supabase = createClient(supabaseUrl, supabaseServiceKey)

    console.log(`[ai-search][execution] execution_id=${execution_id} query="${originalQuery}"`)

    if (isHPMode && recentProductIds.length > 0) {
      try {
        const { data: recentProducts, error: recentError } = await supabase
          .from('products')
          .select('id, name, category, manufacturer:manufacturers(name)')
          .in('id', recentProductIds.slice(0, 5))

        if (!recentError && recentProducts && recentProducts.length > 0) {
          const lastProductName = recentProducts[0]?.name || ''

          const ptPronouns = [
            'esse',
            'essa',
            'este',
            'esta',
            'nesse',
            'nessa',
            'ele',
            'ela',
            'disso',
            'dessa',
            'aquilo',
            'aquela',
          ]
          const enPronouns = ['this', 'that', 'it', 'its', 'these', 'those', 'this one', 'that one']
          const allPronouns = [...ptPronouns, ...enPronouns]
          const lowerQuery = originalQuery.toLowerCase()
          const hasPronoun = allPronouns.some((p) => {
            return new RegExp(`\\b${p.replace(/\s+/g, '\\s+')}\\b`, 'i').test(lowerQuery)
          })

          if (hasPronoun && lastProductName) {
            const genericNouns = [
              'câmera',
              'camera',
              'produto',
              'product',
              'equipamento',
              'equipment',
              'dispositivo',
              'device',
              'item',
              'modelo',
              'model',
              'sistema',
              'system',
              'aparelho',
              'unidade',
              'unit',
              'kit',
              'máquina',
              'maquina',
              'lente',
              'lens',
              'microfone',
              'microphone',
              'iluminador',
              'light',
              'tripé',
              'tripod',
              'gravador',
              'recorder',
              'monitor',
              'switcher',
              'acessório',
              'accessory',
            ]

            let modifiedQuery = originalQuery
            for (const pronoun of allPronouns) {
              const pronounEscaped = pronoun.replace(/\s+/g, '\\s+')
              for (const noun of genericNouns) {
                const nounEscaped = noun.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                const pattern = new RegExp(
                  `\\b${pronounEscaped}\\s+(?:d[aeo]s?\\s+)?${nounEscaped}\\b`,
                  'gi',
                )
                modifiedQuery = modifiedQuery.replace(pattern, lastProductName)
              }
              const standalonePattern = new RegExp(
                `\\b${pronounEscaped}\\b(?![\\s\\w]*(?:câmera|camera|produto|product|equipamento|equipment|dispositivo|device|item|modelo|model|sistema|system|aparelho|unidade|unit|kit|máquina|maquina|lente|lens|microfone|microphone|iluminador|light|tripé|tripod|gravador|recorder|monitor|switcher|acessório|accessory))`,
                'gi',
              )
              modifiedQuery = modifiedQuery.replace(standalonePattern, lastProductName)
            }

            query = modifiedQuery
            console.log(
              `[ai-search] pronoun replacement: original="${originalQuery}" modified="${query}" productName="${lastProductName}"`,
            )
          } else {
            const contextParts = recentProducts.map((p: any) => {
              const parts: string[] = [p.name]
              if (p.category) parts.push(p.category)
              const mfr = p.manufacturer?.name
              if (mfr) parts.push(mfr)
              return parts.join(', ')
            })
            const contextString = contextParts.join('; ')

            if (checkRecentProductsRelevance(originalQuery, recentProducts)) {
              query = `${originalQuery} (considerando produtos: ${contextString})`
              console.log(`[ai-search] recent products context injected: "${contextString}"`)
            } else {
              console.log('[ai-search] recent products context skipped (no relevance)')
            }
          }
        }
      } catch (err: any) {
        console.error('[ai-search] recentProductIds fetch failed:', err?.message || err)
      }
    }

    let history: any[] = []
    if (session_id) {
      const { data: histRows } = await supabase
        .from('chat_messages')
        .select('role, content, type')
        .eq('session_id', session_id)
        .order('created_at', { ascending: false })
        .limit(10)
      if (Array.isArray(histRows))
        history = histRows.reverse().map((row) => ({
          role: row.role,
          content: row.content,
          type: row.type || 'general',
        }))
    }

    const { data: agentSettings } = await supabase
      .from('ai_agent_settings')
      .select('*')
      .maybeSingle()
    const { data: aiSettings } = await supabase.from('ai_settings').select('*').maybeSingle()
    const rawMaxPerManufacturer = Number(aiSettings?.max_products_per_manufacturer)
    const maxPerManufacturer =
      Number.isInteger(rawMaxPerManufacturer) &&
      rawMaxPerManufacturer >= 1 &&
      rawMaxPerManufacturer <= 8
        ? rawMaxPerManufacturer
        : 2
    const customStopWords: string[] = Array.isArray(aiSettings?.custom_stop_words)
      ? aiSettings.custom_stop_words
      : []
    const { data: globalSettings } = await supabase.from('settings').select('key, value')
    const { data: companyInfoRows } = await supabase.from('company_info').select('content, type')
    const { data: avproKeywords } = await supabase
      .from('avpro_keywords')
      .select('keyword, weight, is_blocking')
    const { data: manufacturers } = await supabase.from('manufacturers').select('name')
    const manufacturerList = manufacturers ? manufacturers.map((m) => m.name).join(', ') : ''

    const { data: cacheSettingsRow } = await supabase
      .from('cache_settings')
      .select('mi_expiration_days')
      .maybeSingle()
    const miExpirationDays = cacheSettingsRow?.mi_expiration_days ?? 365

    const globalSettingsMap: Record<string, string> = {}
    if (Array.isArray(globalSettings))
      for (const s of globalSettings) if (s?.key && s?.value) globalSettingsMap[s.key] = s.value

    const institutionalContext =
      Array.isArray(companyInfoRows) && companyInfoRows.length > 0
        ? companyInfoRows
            .filter((r: any) => r.type === 'ai_knowledge' || r.type === 'footer_about')
            .map((r: any) => `[${r.type || 'info'}] ${r.content || ''}`)
            .join('\n')
        : (companyInfoRows as any)?.content || ''

    const keywordList = Array.isArray(avproKeywords) ? avproKeywords : []

    const activeAgents = await getActiveAgents(supabase)
    if (activeAgents.length === 0)
      return new Response(JSON.stringify({ error: 'Nenhum provedor de IA ativo configurado.' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 500,
      })

    let contextualProductData = null
    if (lastReferencedProductId) {
      const { data: product, error: productError } = await supabase
        .from('products')
        .select(
          'id, name, sku, category, description, technical_info, image_url, manufacturer_id, manufacturers(name), price_usd, price_nationalized_sales, price_nationalized_currency, price_usa_rebate',
        )
        .eq('id', lastReferencedProductId)
        .maybeSingle()
      if (!productError && product) {
        let techInfo = product.technical_info
        try {
          if (techInfo) techInfo = JSON.parse(techInfo)
        } catch {}
        contextualProductData = {
          ...product,
          technical_info: techInfo,
          manufacturer: (product.manufacturers as any)?.name || 'N/A',
        }
      }
    }

    const currentProductContext = contextualProductData
      ? {
          id: (contextualProductData.id as string) || lastReferencedProductId || '',
          name: (contextualProductData.name as string) || '',
          manufacturer: (contextualProductData.manufacturer as string) || '',
          category: (contextualProductData.category as string) || '',
        }
      : null

    const currentProductForClassifier = lastReferencedProductId
      ? {
          id: lastReferencedProductId,
          name: contextualProductData?.name || undefined,
          manufacturer: contextualProductData?.manufacturer || undefined,
          category: contextualProductData?.category || undefined,
        }
      : undefined

    let classificationIntent: string | null = null
    let classificationTerms: string[] = []
    try {
      const classification = await classifyIntent(query, supabase, currentProductForClassifier)
      classificationIntent = classification.intent
      classificationTerms = classification.searchTerms || []
      console.log(
        `[ai-search] classifier: intent=${classificationIntent} terms=[${classificationTerms.join(', ')}]`,
      )
    } catch (err: any) {
      console.error('[ai-search] classifier failed, using fallback:', err?.message || err)
    }

    if (classificationIntent !== 'comparison') {
      const beforeFilter = history.length
      history = history.filter((h: any) => h.type !== 'comparison')
      if (beforeFilter !== history.length) {
        console.log(
          `[ai-search] filtered ${beforeFilter - history.length} comparison history messages (intent=${classificationIntent || 'unknown'})`,
        )
      }
    }

    const hpSearchTerm = isHPMode ? cleanPortugueseGenericWords(query) : query
    const hpSearchTermCleaned = applyCustomStopWords(
      removeStopWords(removePunctuation(hpSearchTerm)),
      customStopWords,
    )
    console.log(
      `[hp-search] original="${query}" afterClean="${hpSearchTerm}" afterStopWords="${hpSearchTermCleaned}"`,
    )
    const searchPromise: Promise<any[]> = isHPMode
      ? supabase
          .rpc('execute_ai_search_v3', { search_term: hpSearchTermCleaned })
          .then(({ data }: any) => (data?.stock ? data.stock : []))
      : Promise.resolve([])

    const searchQuery = removeStopWords(query) || query
    logCascade('A', 'stopwords', true, query, `cleaned="${searchQuery}"`)

    // ── Roteamento determinístico de marcas/fabricantes atendidos ──
    const allDbManufacturers: string[] = (manufacturers || [])
      .map((m: any) => (m.name || '').trim())
      .filter((n: string) => n.length > 0)

    const lowerOriginalQuery = originalQuery.toLowerCase().trim()
    const isBrandListQuestion =
      /\b(quais|quais\s+s[aã]o|qual|lista(?:r)?|quaisquer)\b.*?\b(marcas|fabricantes)\b/i.test(
        lowerOriginalQuery,
      ) ||
      /\b(marcas|fabricantes)\b.*?\b(trabalham|atendem|vendem|comercializam|possuem|tem|dispon[ií]veis|catalogad[ao]s)\b/i.test(
        lowerOriginalQuery,
      ) ||
      /\b(com\s+quais|que)\b.*?\b(marcas|fabricantes)\b/i.test(lowerOriginalQuery)

    // Detecção de "vocês trabalham com [marca]?", "tem [marca]?", "vendem [marca]?"
    // apenas quando o foco é a marca/fabricante em si como parceira/catálogo atendido
    let brandInquiryName: string | null = null
    const specificBrandPatterns = [
      /(?:voc[eê]s?\s+)?(?:trabalham|atendem|vendem|operam)\s+com\s+([a-zA-Z0-9\s\-]+?)(?:\?|\.|$|\s+(?:no\s+brasil|aqui|hoje))/i,
      /(?:tem|possuem)\s+a\s+marca\s+([a-zA-Z0-9\s\-]+?)(?:\?|\.|$)/i,
      /(?:a\s+marca|o\s+fabricante)\s+([a-zA-Z0-9\s\-]+?)\s+(?:[eé]\s+atendid[ao]|faz\s+parte)/i,
    ]

    for (const pat of specificBrandPatterns) {
      const match = pat.exec(lowerOriginalQuery)
      if (match && match[1]) {
        const candidate = match[1].trim()
        // Evita falsos positivos com perguntas genéricas de produto ou palavras muito longas
        const candidateWords = candidate.split(/\s+/)
        if (
          candidate.length >= 2 &&
          candidateWords.length <= 4 &&
          !/c[aâ]mera|lente|produto|trip[eé]|monitor|microfone/i.test(candidate)
        ) {
          brandInquiryName = candidate
          break
        }
      }
    }

    const isBrandQuestion = isBrandListQuestion || brandInquiryName !== null

    if (isBrandQuestion && allDbManufacturers.length > 0) {
      logCascade('B0', 'brand_routing', true, query)

      let brandAnswer = ''

      if (isBrandListQuestion) {
        const formattedList = allDbManufacturers.join(', ')
        const brandSystemPrompt =
          `Você é o consultor da MY WAY BUSINESS. O usuário está perguntando quais marcas/fabricantes a loja trabalha/atende/vende.\n` +
          `Abaixo está a lista ÚNICA e OFICIAL de fabricantes cadastrados no sistema:\n` +
          `Fabricantes disponíveis: ${formattedList}\n\n` +
          `INSTRUÇÕES RÍGIDAS (OBRIGATÓRIO):\n` +
          `- Apresente as marcas da lista acima de forma clara, educada e profissional.\n` +
          `- É TERMINANTEMENTE PROIBIDO inventar, acrescentar ou citar qualquer outra marca fora desta lista exata.\n` +
          `- Não mencione nenhuma feira ou marca externa.\n` +
          `- Informe que trabalhamos com essas marcas em nosso portfólio oficial.`

        try {
          const aiBrandResp = await generateResponse(
            originalQuery,
            {
              agentSettings: { system_prompt: brandSystemPrompt },
              products: [],
              manufacturerList: formattedList,
              history,
            },
            undefined,
            supabase,
          )
          brandAnswer =
            aiBrandResp?.content ||
            `Trabalhamos oficialmente com as seguintes marcas e fabricantes: ${formattedList}.`
        } catch (err) {
          console.error(
            '[ai-search] brand list LLM formatting failed, using deterministic fallback:',
            err,
          )
          brandAnswer = `Trabalhamos oficialmente com as seguintes marcas e fabricantes: ${formattedList}.`
        }
      } else if (brandInquiryName) {
        const targetClean = brandInquiryName.toLowerCase()
        const matchedMfr = allDbManufacturers.find((m) => {
          const mLower = m.toLowerCase()
          return (
            mLower === targetClean || targetClean.includes(mLower) || mLower.includes(targetClean)
          )
        })

        const formattedList = allDbManufacturers.join(', ')
        const isMatched = !!matchedMfr

        const brandSpecificPrompt =
          `Você é o consultor da MY WAY BUSINESS. O usuário perguntou se a loja trabalha com a marca "${brandInquiryName}".\n` +
          `A lista ÚNICA e COMPLETA de marcas/fabricantes atendidos pela loja é:\n` +
          `Fabricantes disponíveis: ${formattedList}\n\n` +
          `Diagnóstico interno: A marca "${brandInquiryName}" ${isMatched ? `ESTÁ na lista oficial como "${matchedMfr}"` : 'NÃO ESTÁ na lista oficial'}.\n\n` +
          `INSTRUÇÕES RÍGIDAS (OBRIGATÓRIO):\n` +
          (isMatched
            ? `- Confirme com clareza que SIM, trabalhamos com ${matchedMfr} em nosso portfólio oficial.\n- Seja prestativo e coloque-se à disposição para ajudar com os equipamentos da marca.`
            : `- Informe com honestidade que NÃO trabalhamos com a marca "${brandInquiryName}".\n- É PROIBIDO inventar que atendemos essa marca.\n- Caso faça sentido, sugira brevemente as marcas mais próximas da lista oficial (${formattedList}) ou convide a verificar os fabricantes disponíveis.\n- NUNCA invente marcas fora da lista oficial.`)

        try {
          const aiBrandResp = await generateResponse(
            originalQuery,
            {
              agentSettings: { system_prompt: brandSpecificPrompt },
              products: [],
              manufacturerList: formattedList,
              history,
            },
            undefined,
            supabase,
          )
          brandAnswer =
            aiBrandResp?.content ||
            (isMatched
              ? `Sim, nós trabalhamos com a marca ${matchedMfr} em nosso portfólio oficial!`
              : `No momento não trabalhamos com a marca ${brandInquiryName}. Nossa linha oficial conta com os seguintes fabricantes: ${formattedList}.`)
        } catch (err) {
          console.error(
            '[ai-search] brand specific inquiry LLM failed, using deterministic fallback:',
            err,
          )
          brandAnswer = isMatched
            ? `Sim, nós trabalhamos com a marca ${matchedMfr} em nosso portfólio oficial!`
            : `No momento não trabalhamos com a marca ${brandInquiryName}. Nossa linha oficial conta com os seguintes fabricantes: ${formattedList}.`
        }
      }

      try {
        if (session_id) {
          await supabase
            .from('chat_messages')
            .insert({ session_id, role: 'user', message: originalQuery, content: originalQuery })
          await supabase.from('chat_messages').insert({
            session_id,
            role: 'assistant',
            message: brandAnswer,
            content: JSON.stringify({
              content: brandAnswer,
              confidence_level: 'high',
              referenced_internal_products: [],
              should_show_whatsapp_button: false,
              ai_referenced_count: 0,
              full_search_results: 0,
              type: 'institutional',
            }),
            type: 'institutional',
          })
        }
      } catch (persistErr: any) {
        console.error(
          '[ai-search] brand routing persistence failed:',
          persistErr?.message || persistErr,
        )
      }

      const brandResult = {
        content: brandAnswer,
        confidence_level: 'high',
        referenced_internal_products: [],
        should_show_whatsapp_button: false,
        ai_referenced_count: 0,
        full_search_results: 0,
        execution_id,
      }
      return new Response(JSON.stringify(brandResult), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      })
    }

    const isInstClassification =
      classificationIntent !== null
        ? classificationIntent === 'institutional'
        : searchQuery.trim().length > 0 && isInstitutionalQuery(searchQuery)
    if (isInstClassification) {
      logCascade('B', 'institutional', true, query)

      let instContent = ''
      if (institutionalContext && institutionalContext.trim().length > 0) {
        instContent = filterInstitutionalByQuery(institutionalContext, query)
      } else {
        instContent =
          'Para informações sobre nossa loja, entre em contato pelo WhatsApp ou telefone.'
      }

      try {
        if (session_id) {
          await supabase
            .from('chat_messages')
            .insert({ session_id, role: 'user', message: originalQuery, content: originalQuery })
          await supabase.from('chat_messages').insert({
            session_id,
            role: 'assistant',
            message: instContent,
            content: JSON.stringify({
              content: instContent,
              confidence_level: 'high',
              referenced_internal_products: [],
              should_show_whatsapp_button: false,
              ai_referenced_count: 0,
              full_search_results: 0,
              type: 'institutional',
            }),
            type: 'institutional',
          })
        }
      } catch (persistErr: any) {
        console.error(
          '[ai-search] institutional persistence failed:',
          persistErr?.message || persistErr,
        )
      }

      const instResult = {
        content: instContent,
        confidence_level: 'high',
        referenced_internal_products: [],
        should_show_whatsapp_button: false,
        ai_referenced_count: 0,
        full_search_results: 0,
        execution_id,
      }
      return new Response(JSON.stringify(instResult), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      })
    }

    let searchEntities = extractEntities(searchQuery)
    console.log('[ai-search] searchEntities:', JSON.stringify(searchEntities))

    if (classificationTerms.length > 0) {
      const termSet = new Set(searchEntities.map((e: string) => e.toLowerCase()))
      for (const term of classificationTerms) {
        if (!termSet.has(term.toLowerCase())) {
          searchEntities.push(term)
        }
      }
      console.log(
        '[ai-search] searchEntities after classifier injection:',
        JSON.stringify(searchEntities),
      )
    }
    // === DETECÇÃO DE QUERY COMPARATIVA ===
    // Se a query contém palavras-chave de comparação, extrai entidades
    // e faz múltiplas chamadas ao search_products_v2
    async function executeComparisonSearch(query: string, supabase: any): Promise<any[]> {
      const lowerQuery = query.toLowerCase()

      // Detecta padrões de comparação
      const comparisonPatterns = [
        /compare\s+(.+?)\s+(?:com|e|vs|versus|contra|x)\s+(.+)/i,
        /comparar\s+(.+?)\s+(?:com|e|vs|versus|contra|x)\s+(.+)/i,
        /(.+?)\s+(?:vs|versus|x)\s+(.+)/i,
        /melhores?\s+(.+?)\s+(?:e|com)\s+(.+)/i,
        /diferença\s+(?:entre\s+)?(.+?)\s+(?:e|com)\s+(.+)/i,
        /qual\s+(?:é|e)?\s*(?:o\s+)?melhor\s+(?:entre|de)\s+(.+?)\s+(?:e|ou|com)\s+(.+)/i,
      ]

      let match: RegExpExecArray | null = null
      for (const pattern of comparisonPatterns) {
        match = pattern.exec(lowerQuery)
        if (match) break
      }

      // No comparison pattern detected — return empty so normal search handles the query
      if (!match) return []

      // Extrai as duas partes da comparação
      const part1 = match[1]
        .trim()
        .replace(/\b(d[aeo]s?\s*)?(melhor|melhores)\b/g, '')
        .trim()
      const part2 = match[2]
        .trim()
        .replace(/\b(d[aeo]s?\s*)?(melhor|melhores)\b/g, '')
        .trim()

      // Extrai fabricantes/termos relevantes de cada parte
      const manufacturerPatterns = ['sony', 'canon', 'datavideo', 'panasonic', 'jvc', 'blackmagic']

      // Usa a parte COMPLETA como termo de busca, não só o fabricante
      const searchTerms1 = part1
      const searchTerms2 = part2

      // Limpa stop words de cada termo antes de buscar
      const q1 =
        applyCustomStopWords(
          removeStopWords(removePunctuation(cleanPortugueseGenericWords(searchTerms1))),
          customStopWords,
        ) || searchTerms1
      const q2 =
        applyCustomStopWords(
          removeStopWords(removePunctuation(cleanPortugueseGenericWords(searchTerms2))),
          customStopWords,
        ) || searchTerms2

      console.log(`[comparison] Split query: "${q1}" | "${q2}"`)

      const [result1, result2] = await Promise.all([
        supabase.rpc('execute_ai_search_v3', { search_term: q1 }),
        supabase.rpc('execute_ai_search_v3', { search_term: q2 }),
      ])

      const data1 = result1.data?.stock || []
      const data2 = result2.data?.stock || []

      console.log('[comparison] result1 count:', data1.length, '| result2 count:', data2.length)
      console.log('[comparison] result1 ids:', data1.map((p) => p.id).join(','))
      console.log('[comparison] result2 ids:', data2.map((p) => p.id).join(','))

      // Une e deduplica
      const ids1 = (data1 || []).map((p: any) => p.id)
      const ids2 = (data2 || []).map((p: any) => p.id)
      const allIds = [...new Set([...ids1, ...ids2])]

      if (allIds.length === 0) return []

      // Busca os produtos completos
      const { data: fullProducts } = await supabase
        .from('products')
        .select('*, manufacturer_id, manufacturers(name)') // ← JOINS COM FABRICANTE
        .in('id', allIds)

      // Preserva a ordem: produtos da query 1 primeiro, depois query 2
      const orderedIds = [...ids1, ...ids2.filter((id: string) => !ids1.includes(id))]

      const allProducts = orderedIds
        .map((id: string) => {
          const p = (fullProducts || []).find((p: any) => p.id === id)
          if (!p) return null
          return {
            ...p,
            manufacturer: p.manufacturers?.name || p.manufacturer || null,
          }
        })
        .filter(Boolean)

      // === Investigation Step 1 ===
      // a) The .slice(0, 10) was previously applied here, inside executeComparisonSearch
      //    in supabase/functions/ai-search/index.ts
      // b) The variable that received the sliced result was `result` (returned below)
      // c) Before slicing, data1 (side 1) and data2 (side 2) are still in scope
      // d) The two variables are `data1` (result1) and `data2` (result2)
      //
      // === Investigation Step 2 ===
      // a) Product objects do NOT have a `side` field; manufacturer_id exists but does
      //    not directly indicate which comparison side the product came from
      // b) The only reliable way is to compare product IDs against data1 and data2 arrays

      // === Implementation Step 3: Balanced comparison distribution ===
      const side1Ids = new Set((data1 || []).map((p: any) => p.id))
      const side2Ids = new Set((data2 || []).map((p: any) => p.id))
      const side1Products = allProducts.filter((p: any) => side1Ids.has(p.id))
      const side2Products = allProducts.filter((p: any) => side2Ids.has(p.id))
      const takeFromSide1 = Math.min(5, side1Products.length)
      const takeFromSide2 = Math.min(5, side2Products.length)
      const finalSide1 = side1Products.slice(0, Math.max(1, takeFromSide1))
      const finalSide2 = side2Products.slice(0, Math.max(1, takeFromSide2))
      const interleaved: any[] = []
      const maxLen = Math.max(finalSide1.length, finalSide2.length)
      for (let i = 0; i < maxLen && interleaved.length < 10; i++) {
        if (i < finalSide1.length && interleaved.length < 10) {
          interleaved.push(finalSide1[i])
        }
        if (i < finalSide2.length && interleaved.length < 10) {
          interleaved.push(finalSide2[i])
        }
      }

      console.log(`[comparison] Total unique products: ${interleaved.length}`)
      return interleaved
    }

    // ── Variáveis de escopo do handler ──
    let level1Products: any[] = []
    let featured: any[] = []
    let cards: any[] = []
    let aiResult: any = { content: '' }
    let contextForAI: any = {
      agentSettings,
      aiSettings,
      products: [],
      manufacturerList: [],
      history,
      currentProductId: lastReferencedProductId,
      contextualProductData,
      productPagePrompt: productPagePrompt || undefined,
      currentProductContext: currentProductContext || undefined,
      imageProxyUrl: IMAGE_PROXY_URL,
    }
    const SEARCHABLE = [
      'categorizar',
      'catalog',
      'comparison',
      'specs',
      'product',
      'features',
      'accessory',
      'pricing',
      'recommendation',
      'compatibility',
    ]

    // ── Market Intelligence search ──
    // Extract keywords from the user's original, clean query — NOT the full context-injected question.
    const miCleaned = applyCustomStopWords(
      removeStopWords(removePunctuation(cleanPortugueseGenericWords(originalQuery))),
      customStopWords,
    )
    const miKeywords: string[] = miCleaned.split(/\s+/).filter((w) => w.length > 2)

    let marketIntelligenceData: Array<any> = []
    try {
      const { data: miRaw, error: miError } = await supabase.rpc('search_market_intelligence', {
        keywords: miKeywords,
      })
      if (!miError && Array.isArray(miRaw)) {
        const now = Date.now()
        const maxAgeMs = miExpirationDays * 24 * 60 * 60 * 1000
        marketIntelligenceData = miRaw
          .filter((mi: any) => {
            if (!mi.created_at) return false
            return now - new Date(mi.created_at).getTime() <= maxAgeMs
          })
          .slice(0, 3)
        console.log(
          `[ai-search] market_intelligence: keywords=[${miKeywords.join(', ')}] raw=${miRaw.length} filtered=${marketIntelligenceData.length}`,
        )
        for (const mi of marketIntelligenceData) {
          const title = mi.title || '(sem título)'
          const source = mi.source_url ? `(Fonte: ${mi.source_url})` : '(Fonte: N/A)'
          const event = mi.event_name ? `(Evento: ${mi.event_name})` : ''
          console.log(`[ai-search][debug-mi] ${title} ${source} ${event}`)
        }
      }
    } catch (miErr: any) {
      console.error('[ai-search] market_intelligence search failed:', miErr?.message || miErr)
    }

    // ── Resolve MI referenced products ──
    let miReferencedProducts: any[] = []
    if (marketIntelligenceData.length > 0) {
      const allMiProductIds: string[] = []
      for (const mi of marketIntelligenceData) {
        if (Array.isArray(mi.referenced_product_ids)) {
          for (const pid of mi.referenced_product_ids) {
            if (typeof pid === 'string' && !allMiProductIds.includes(pid)) {
              allMiProductIds.push(pid)
            }
          }
        }
      }
      if (allMiProductIds.length > 0) {
        const { data: miProducts } = await supabase
          .from('products')
          .select(
            'id, name, sku, category, description, technical_info, image_url, price_usd, price_brl, price_nationalized_sales, price_nationalized_currency, manufacturer_id, manufacturers(name)',
          )
          .in('id', allMiProductIds)
        if (miProducts && miProducts.length > 0) {
          miReferencedProducts = miProducts
            .map((p: any) => ({ ...p, manufacturer: p.manufacturers?.name || null }))
            .slice(0, 6)
          console.log(
            `[ai-search] MI referenced products resolved: ${miReferencedProducts.length} (from ${allMiProductIds.length} ids)`,
          )
        }
      }
    }

    // ── Stage C: Search Products ──
    if (SEARCHABLE.includes(classificationIntent) && query && query.trim().length > 0) {
      try {
        // MODO COMPARAÇÃO: usa APENAS query limpa via stop words, SEM classificationTerms
        const comparisonQuery = applyCustomStopWords(
          cleanPortugueseGenericWords(query),
          customStopWords,
        )

        console.log(`[cascata][comparison] original="${query}" cleaned="${comparisonQuery}"`)

        const comparisonResults = await executeComparisonSearch(query, supabase)

        if (comparisonResults.length > 0) {
          level1Products = comparisonResults
          featured = comparisonResults
          cards = comparisonResults

          console.log(`[cascata] Stage C: comparison mode — ${comparisonResults.length} products`)

          console.log(
            '[CURADORIA] ANTES - total produtos:',
            comparisonResults?.length || level1Products?.length,
            'IDs:',
            JSON.stringify((comparisonResults || level1Products).map((p: any) => p.id)),
          )
          console.log('[CURADORIA] Modo comparação ativo — pulando curadoria')
          console.log(
            '[CURADORIA] DEPOIS - total produtos:',
            level1Products?.length || featured?.length,
            'IDs:',
            JSON.stringify((level1Products || featured).map((p: any) => p.id)),
          )

          contextForAI = {
            agentSettings,
            aiSettings,
            products: mergeWithMiProducts(featured, miReferencedProducts),
            manufacturerList,
            history,
            currentProductId: lastReferencedProductId,
            contextualProductData,
            productPagePrompt: productPagePrompt || undefined,
            currentProductContext: currentProductContext || undefined,
            imageProxyUrl: IMAGE_PROXY_URL,
            marketIntelligence: marketIntelligenceData,
          }

          // ✅ GERAR RESPOSTA AI ANTES DE RETORNAR
          aiResult = await generateResponse(query, contextForAI, undefined, supabase)

          const productLookup = new Map(level1Products.map((p: any) => [p.id, p]))

          return await persistAndReturn(
            {
              ...aiResult,
              referenced_internal_products: cards.map((p: any) => p.id),
              referenced_product_data: cards.map((p: any) => {
                const fullProduct = productLookup.get(p.id) || p
                return {
                  id: fullProduct.id,
                  name: fullProduct.name,
                  image_url: proxyExternalImageUrl(fullProduct.image_url || ''),
                  price_usd: fullProduct.price_usd,
                  price_brl: fullProduct.price_brl,
                }
              }),
              ai_referenced_count: cards.length,
              full_search_results: cards.length || level1Products.length,
            },
            'products',
          )
        } else {
          // ═══ MODO NORMAL ═══

          let enrichedQuery: string
          if (
            (classificationIntent === 'accessory' || classificationIntent === 'compatibility') &&
            classificationTerms.length > 0
          ) {
            const manufacturerNames = new Set(
              (manufacturers || []).map((m: any) => m.name.toLowerCase()),
            )
            const filteredTerms = classificationTerms.filter(
              (t) => !manufacturerNames.has(t.toLowerCase()),
            )
            const termsToUse = filteredTerms.length > 0 ? filteredTerms : classificationTerms
            enrichedQuery = applyCustomStopWords(
              removeStopWords(removePunctuation(termsToUse.join(' '))),
              customStopWords,
            )
            console.log(
              `[enriched-query] accessory/compatibility — classifier terms: ${JSON.stringify(classificationTerms)} → filtered: ${JSON.stringify(filteredTerms)} → query="${enrichedQuery}"`,
            )
          } else {
            enrichedQuery = applyCustomStopWords(
              removeStopWords(
                removePunctuation(isHPMode ? cleanPortugueseGenericWords(query) : query),
              ),
              customStopWords,
            )
          }
          console.log(
            `[enriched-query] original="${query}" cleaned="${isHPMode ? cleanPortugueseGenericWords(query) : query}" afterStopWords="${enrichedQuery}" mode=${isHPMode ? 'HP' : 'PP'}`,
          )
          if (
            currentProductContext?.name &&
            classificationIntent !== 'accessory' &&
            classificationIntent !== 'compatibility'
          ) {
            // SE for query comparativa, NÃO adiciona manufacturer do produto atual
            const lowerQuery = query.toLowerCase()
            const isComparisonQuery =
              /^(compare|comparar|vs|versus|x)\b|(\b(compare|comparar|vs|versus|x|ou)\b)/i.test(
                lowerQuery,
              )

            if (isComparisonQuery) {
              console.log(
                `[enriched-query] comparison query detected, skipping manufacturer injection`,
              )
            } else {
              const manufacturer = currentProductContext.manufacturer
              if (manufacturer && manufacturer !== 'N/A') {
                enrichedQuery = applyCustomStopWords(
                  removeStopWords(
                    removePunctuation(
                      `${isHPMode ? cleanPortugueseGenericWords(query) : query} ${manufacturer}`,
                    ),
                  ),
                  customStopWords,
                )
              }
              console.log(
                `[enriched-query] manufacturer="${manufacturer}" final="${enrichedQuery}"`,
              )
            }
          }

          console.log('[enriched] calling execute_ai_search_v3 with search_term:', enrichedQuery)

          const result = await supabase.rpc('execute_ai_search_v3', {
            search_term: enrichedQuery,
          })
          const rpcResults = result.data?.stock || []
          const rpcError = result.error

          console.log(
            '[enriched] rpc returned:',
            rpcResults.length,
            'products | ids:',
            rpcResults.map((p) => p.id).join(','),
          )
          console.log('[enriched] rpc error:', rpcError)

          if (!rpcError && rpcResults && Array.isArray(rpcResults) && rpcResults.length > 0) {
            const orderedIds: string[] = rpcResults.map((p: any) => p.id)
            const { data: fullProducts, error: fetchError } = await supabase
              .from('products')
              .select(
                'id, name, sku, category, description, technical_info, image_url, price_usd, price_brl, price_nationalized_sales, price_nationalized_currency, price_usa_rebate, weight, is_discontinued, manufacturer_id, manufacturers(name)',
              )
              .in('id', orderedIds)

            console.log(
              '[DEBUG] fullProducts sample:',
              JSON.stringify(
                fullProducts?.slice(0, 3).map((p: any) => ({
                  id: p.id,
                  name: p.name,
                  manufacturer_id: p.manufacturer_id,
                  manufacturers: p.manufacturers,
                  manufacturer_mapped: p.manufacturers?.name || p.manufacturer || null,
                })),
              ),
            )

            if (!fetchError && fullProducts) {
              // Barreira dupla: descarta produtos descontinuados antes do filtro de relevância e curadoria
              const activeFullProducts = fullProducts.filter((p: any) => p.is_discontinued !== true)
              const productMap = new Map(activeFullProducts.map((p: any) => [p.id, p]))
              level1Products = orderedIds
                .map((id: string) => productMap.get(id))
                .filter((p: any) => p !== undefined)
            }
          }

          // ═══ FILTRO DE RELEVÂNCIA UNIFICADO E DEDUPLICADO ═══
          const queryAnalysis = analyzeQueryTokens(
            enrichedQuery || query || '',
            searchEntities,
            classificationIntent || 'catalog',
          )
          console.log(
            `[relevance-engine] Query tokens: objects=[${queryAnalysis.objectTokens.join(', ')}] qualifiers=[${queryAnalysis.qualifierTokens.join(', ')}] intent=${queryAnalysis.intent}`,
          )

          const beforeUnifiedFilter = level1Products.length
          const unifiedFilterResult = applyUnifiedRelevanceFilter(level1Products, queryAnalysis, {
            minResults: 3,
            minScore: 6,
          })
          level1Products = unifiedFilterResult.filtered
          console.log(
            `[curation] Unified relevance filter applied stage=${unifiedFilterResult.stageUsed} before=${beforeUnifiedFilter} after=${level1Products.length}`,
          )

          // ── STEP 3: Diagnostic Logs (ANTES) ──
          console.log(
            '[CURADORIA] ANTES - total produtos:',
            comparisonResults?.length || level1Products?.length,
            'IDs:',
            JSON.stringify((comparisonResults || level1Products).map((p: any) => p.id)),
          )

          // ── STEP 4: Early return guard for comparison mode ──
          if ((comparisonResults && comparisonResults.length > 0) || detectComparison(query)) {
            console.log('[CURADORIA] Modo comparação ativo — pulando curadoria')
            featured = level1Products
            cards = level1Products
          } else {
            // ═══ Verifica se a query menciona um fabricante específico ═══
            // Skip manufacturer filter for accessory/compatibility intents
            const queryLower = query.toLowerCase()
            const mentionedManufacturer =
              classificationIntent === 'accessory' || classificationIntent === 'compatibility'
                ? undefined
                : manufacturers?.find((m: any) => queryLower.includes(m.name.toLowerCase()))

            if (mentionedManufacturer) {
              // Filtra APENAS produtos do fabricante mencionado
              const filteredByManufacturer = level1Products.filter((p: any) => {
                const pMfr = (p.manufacturers?.name || p.manufacturer || p.brand || '')
                  .toLowerCase()
                  .trim()
                return pMfr === mentionedManufacturer.name.toLowerCase().trim()
              })

              if (filteredByManufacturer.length >= 3) {
                // Tem produtos suficientes → usa só esses, sem balancear
                featured = filteredByManufacturer.slice(0, 10)
                cards = featured
                console.log(
                  `[curation] Query menciona fabricante "${mentionedManufacturer.name}" — pulando balanceamento. ` +
                    `${filteredByManufacturer.length} produtos encontrados, usando ${featured.length}.`,
                )
              } else if (filteredByManufacturer.length > 0) {
                // Poucos produtos do fabricante, usa eles + complementa
                const others = level1Products.filter((p: any) => {
                  const pMfr = (p.manufacturers?.name || p.manufacturer || p.brand || '')
                    .toLowerCase()
                    .trim()
                  return pMfr !== mentionedManufacturer.name.toLowerCase().trim()
                })
                featured = [...filteredByManufacturer, ...others].slice(0, 10)
                cards = featured
                console.log(
                  `[curation] Query menciona fabricante "${mentionedManufacturer.name}" — ` +
                    `${filteredByManufacturer.length} produtos do fabricante + complemento.`,
                )
              } else {
                // Não encontrou produtos do fabricante mencionado → cai no balanceamento normal
                fallbackToBalancing()
              }
            } else {
              fallbackToBalancing()
            }

            function fallbackToBalancing() {
              // ═══ Curadoria balanceada por fabricante: ordenando por relevância ANTES do round-robin ═══
              const balanced = balanceProductsByManufacturer(
                unifiedFilterResult.scored.filter((sp) =>
                  level1Products.some((p: any) => p.id === sp.product.id),
                ),
                maxPerManufacturer,
                10,
              )
              featured = balanced
              cards = balanced
              console.log(
                `[curation] total=${level1Products.length} balanced=${balanced.length} maxPerManufacturer=${maxPerManufacturer} (ordered by relevance score prior to round-robin)`,
              )
            }
          }

          // ── STEP 3: Diagnostic Logs (DEPOIS) ──
          console.log(
            '[CURADORIA] DEPOIS - total produtos:',
            level1Products?.length || featured?.length,
            'IDs:',
            JSON.stringify((level1Products || featured).map((p: any) => p.id)),
          )

          // ═══ Relevance filter unificado: usa o mesmo resultado do motor de relevância ═══
          // Se após a curadoria balanceada houver produtos, featured e cards já estão calibrados.
          // Degradação graciosa garante que featured nunca fique vazio se o catálogo continha produtos.
          // ═══ ACESSÓRIOS APROVADOS (product_compatibilities) ═══
          // Roda depois da curadoria de propósito: quando a query pede
          // acessórios de um produto do catálogo, o vínculo aprovado manda
          // e a busca por palavra-chave é descartada.
          try {
            const compatProducts = await resolveCompatProducts(
              supabase,
              originalQuery,
              lastReferencedProductId,
              classificationIntent,
            )
            if (compatProducts.length > 0) {
              level1Products = compatProducts
              featured = compatProducts
              cards = compatProducts
              console.log(
                `[compat] usando ${compatProducts.length} vinculos aprovados: ${compatProducts
                  .slice(0, 6)
                  .map((p: any) => p.name)
                  .join(' | ')}`,
              )
            }
          } catch (compatErr) {
            console.error('[compat] erro ao resolver compatibilidades:', compatErr)
          }

          if (featured.length === 0 && level1Products.length > 0) {
            console.log(
              '[relevance-filter] featured was empty after curation, falling back to top level1Products',
            )
            featured = level1Products.slice(0, 10)
            cards = featured
          }

          // ═══ Gerar resposta e retornar (only if products survived relevance filter) ═══
          if (featured.length > 0) {
            contextForAI = {
              agentSettings,
              aiSettings,
              products: mergeWithMiProducts(featured, miReferencedProducts),
              manufacturerList,
              history,
              currentProductId: lastReferencedProductId,
              contextualProductData,
              productPagePrompt: productPagePrompt || undefined,
              currentProductContext: currentProductContext || undefined,
              imageProxyUrl: IMAGE_PROXY_URL,
              marketIntelligence: marketIntelligenceData,
            }

            aiResult = await generateResponse(query, contextForAI, undefined, supabase)
            return await persistAndReturn(
              {
                ...aiResult,
                referenced_internal_products: cards.map((p: any) => p.id),
                referenced_product_data: cards.map((p: any) => {
                  const rawUrl = p.image_url || p.thumbnail_url || p.image || ''
                  return {
                    id: p.id,
                    name: p.name,
                    image_url: proxyExternalImageUrl(rawUrl),
                    price_usd: p.price_usd,
                    price_brl: p.price_brl,
                  }
                }),
                ai_referenced_count: cards.length,
                full_search_results: cards.length || level1Products.length,
              },
              'products',
            )
          }

          console.log(
            '[relevance-filter] Product list is empty after filtering — falling through to MI-only or not-found block',
          )
        }

        // ATENÇÃO: código abaixo não executa (ambos os branches do if/else têm return)
        // Mantido para referência — pode ser removido em refatoração futura

        // Contexto para IA — usa featured (que em modo comparação = comparisonResults)
        contextForAI = {
          agentSettings,
          aiSettings,
          products: featured,
          manufacturerList,
          history,
          currentProductId: lastReferencedProductId,
          contextualProductData,
          productPagePrompt: productPagePrompt || undefined,
          currentProductContext: currentProductContext || undefined,
          imageProxyUrl: IMAGE_PROXY_URL, // ← ADICIONE AQUI
          marketIntelligence: marketIntelligenceData,
        }

        console.log(
          `[price-check] Stage C final: level1=${level1Products.length} featured=${featured.length} cards=${cards.length}`,
        )
      } catch (err) {
        console.error('[cascata] Stage C error:', err)
      }
    }

    if (level1Products.length > 0 && isGenericSearch(searchQuery)) {
      level1Products = filterAccessories(level1Products)
    }

    const filters = extractFilters(query)
    if (Object.keys(filters).length > 0 && level1Products.length > 0) {
      const filtered = applyZoomFilter(level1Products, filters)
      if (filtered.length > 0) level1Products = filtered
    }

    const isComparison = detectComparison(query)
    if (isComparison) {
      console.log(`[ai-search] COMPARISON DETECTED`)
    }

    const level1ContextStr = buildProductContext(level1Products)
    console.log(`[ai-search] level1Products: ${level1Products.length} products`)

    async function persistAndReturn(aiResult: any, type: string): Promise<Response> {
      let referencedInternalProducts = Array.isArray(aiResult.referenced_internal_products)
        ? [...aiResult.referenced_internal_products]
        : []
      let aiReferencedProducts = Array.isArray(aiResult.ai_referenced_products)
        ? [...aiResult.ai_referenced_products]
        : [...referencedInternalProducts]

      if (
        lastReferencedProductId &&
        !referencedInternalProducts.includes(lastReferencedProductId)
      ) {
        referencedInternalProducts.push(lastReferencedProductId)
        if (!aiReferencedProducts.includes(lastReferencedProductId)) {
          aiReferencedProducts.push(lastReferencedProductId)
        }
      }

      const aiReferencedCount = aiReferencedProducts.length

      if (session_id) {
        await supabase
          .from('chat_messages')
          .insert({ session_id, role: 'user', message: originalQuery, content: originalQuery })
        await supabase.from('chat_messages').insert({
          session_id,
          role: 'assistant',
          message: aiResult.content,
          content: JSON.stringify({
            ...aiResult,
            referenced_internal_products: referencedInternalProducts,
            ai_referenced_products: aiReferencedProducts,
          }),
          type,
        })
      }

      // full_search_results para cards: usa level1Products (ou cards) em vez do searchPromise
      const fullSearchResults = cards || level1Products || []

      const result: any = {
        content: aiResult.content,
        confidence_level: aiResult.confidence_level,
        referenced_internal_products: referencedInternalProducts,
        ai_referenced_products: aiReferencedProducts,
        should_show_whatsapp_button: aiResult.should_show_whatsapp_button,
        ai_referenced_count: aiReferencedCount,
        full_search_results: fullSearchResults,
        referenced_product_data: aiResult.referenced_product_data || null,
      }

      if (typeof result.content === 'string') {
        result.content = result.content.trim()
        // LIMPEZA (13/11/2026): o modelo às vezes vaza as chaves do contrato
        // JSON como texto markdown no fim da resposta ("**should_show_whatsapp_button:** true").
        // Isso aparecia na tela. Remove a linha e separadores órfãos.
        result.content = result.content
          .replace(
            /^[\s\-*_`]*(should_show_whatsapp_button|confidence_level|referenced_internal_products|ai_referenced_products)\s*[\*_`]*\s*:\s*[\s\S]{0,40}?$/gim,
            '',
          )
          .replace(/\n{3,}/g, '\n\n')
          .replace(/\s*\n\s*---\s*$/, '')
          .trim()
        if (result.content.startsWith('{') && result.content.includes('"content"')) {
          try {
            const parsed = JSON.parse(result.content)
            if (parsed && typeof parsed.content === 'string') {
              result.content = parsed.content.trim()
              console.log(`[ai-search] extracted content from JSON-wrapped response`)
            }
          } catch {}
        }
        if (
          lastReferencedProductId &&
          globalSettingsMap['transparency_note'] &&
          result.referenced_internal_products.length > 0
        )
          result.content += '\n\n' + globalSettingsMap['transparency_note']
      }

      if (result.referenced_internal_products.length > 0) {
        const { data: groundedProducts } = await supabase
          .from('products')
          .select(
            'id, name, price_usd, price_nationalized_sales, price_nationalized_currency, image_url, category, description, technical_info, sku, weight, is_discontinued, price_usa_rebate, date_rebate, manufacturer_id, manufacturer:manufacturers(name)',
          )
          .in('id', result.referenced_internal_products)
        if (groundedProducts) {
          // Barreira dupla: descarta produtos descontinuados da lista groundedProducts
          const activeGroundedProducts = groundedProducts.filter(
            (p: any) => p.is_discontinued !== true,
          )
          const aiIdSet = new Set(aiReferencedProducts)
          result.products = activeGroundedProducts
            .map((p: any) => ({
              ...p,
              manufacturer: (p.manufacturer as any)?.name || (p as any).manufacturer_name || 'N/A',
            }))
            .sort((a: any, b: any) => {
              const aIsAi = aiIdSet.has(a.id) ? 0 : 1
              const bIsAi = aiIdSet.has(b.id) ? 0 : 1
              return aIsAi - bIsAi
            })
        }
      }

      if (lastReferencedProductId && result.products) {
        const originProduct = result.products.find((p: any) => p.id === lastReferencedProductId)
        if (originProduct) {
          if (!result.referenced_product_data) result.referenced_product_data = []
          const hasOrigin = result.referenced_product_data.some(
            (p: any) => p.id === lastReferencedProductId,
          )
          if (!hasOrigin) {
            result.referenced_product_data.push({
              id: originProduct.id,
              name: originProduct.name,
              image_url: proxyExternalImageUrl(originProduct.image_url),
              price_usd: originProduct.price_usd,
              price_brl: originProduct.price_brl,
            })
          }
        }
        const idxRef = result.referenced_internal_products.indexOf(lastReferencedProductId)
        if (idxRef !== -1) result.referenced_internal_products.splice(idxRef, 1)
        const idxAi = result.ai_referenced_products.indexOf(lastReferencedProductId)
        if (idxAi !== -1) {
          result.ai_referenced_products.splice(idxAi, 1)
          result.ai_referenced_count = result.ai_referenced_products.length
        }
        result.products = result.products.filter((p: any) => p.id !== lastReferencedProductId)
      }

      if (Array.isArray(result.products)) {
        const seenProductNames = new Set<string>()
        result.products = result.products.filter((p: any) => {
          const normalized = normalizeProductName(p.name || '')
          if (!normalized || !seenProductNames.has(normalized)) {
            if (normalized) seenProductNames.add(normalized)
            return true
          }
          console.log(
            `[dedup] Removed duplicate product by name: "${p.name}" (normalized: "${normalized}")`,
          )
          return false
        })
        const validProductIds = new Set(result.products.map((p: any) => p.id))
        if (Array.isArray(result.referenced_internal_products)) {
          result.referenced_internal_products = result.referenced_internal_products.filter(
            (id: string) => validProductIds.has(id),
          )
        }
        if (Array.isArray(result.ai_referenced_products)) {
          result.ai_referenced_products = result.ai_referenced_products.filter((id: string) =>
            validProductIds.has(id),
          )
          result.ai_referenced_count = result.ai_referenced_products.length
        }
      }
      if (Array.isArray(result.referenced_product_data)) {
        const seenDataNames = new Set<string>()
        result.referenced_product_data = result.referenced_product_data.filter((p: any) => {
          const normalized = normalizeProductName(p.name || '')
          if (!normalized || !seenDataNames.has(normalized)) {
            if (normalized) seenDataNames.add(normalized)
            return true
          }
          console.log(`[dedup] Removed duplicate referenced_product_data by name: "${p.name}"`)
          return false
        })
      }

      if (typeof result.content === 'string' && Array.isArray(result.products)) {
        const productMap = new Map(result.products.map((p: any) => [p.id, p]))
        const processedProductIds = new Set<string>()
        const insertedNormalizedNames = new Set<string>()

        // 1) Replace [PRODUCT:id] markers with image markdown
        const markerRegex =
          /(?:\[PRODUCT:|<!--\s*PRODUCT(?:_IMAGE)?:\s*)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\s*-->|\])/gi
        let markerMatch: RegExpExecArray | null
        const markerReplacements: { start: number; end: number; replacement: string }[] = []

        while ((markerMatch = markerRegex.exec(result.content)) !== null) {
          const productId = markerMatch[1]
          const product = productMap.get(productId)
          processedProductIds.add(productId)

          if (!product) {
            markerReplacements.push({
              start: markerMatch.index,
              end: markerMatch.index + markerMatch[0].length,
              replacement: '',
            })
            continue
          }

          const rawUrl = product.image_url || ''
          if (!rawUrl) {
            markerReplacements.push({
              start: markerMatch.index,
              end: markerMatch.index + markerMatch[0].length,
              replacement: '',
            })
            continue
          }

          const proxiedUrl = proxyExternalImageUrl(rawUrl)

          const productName = (product.name || '').trim() || 'Product'
          const escapedUrl = proxiedUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const htmlImgRegex = new RegExp(`<img[^>]*src=["']${escapedUrl}["']`, 'i')
          const markdownImgRegex = new RegExp(`!\\[[^\\]]*\\]\\(${escapedUrl}\\)`, 'i')

          if (htmlImgRegex.test(result.content) || markdownImgRegex.test(result.content)) {
            markerReplacements.push({
              start: markerMatch.index,
              end: markerMatch.index + markerMatch[0].length,
              replacement: '',
            })
            continue
          }

          markerReplacements.push({
            start: markerMatch.index,
            end: markerMatch.index + markerMatch[0].length,
            replacement: `![${productName}](${proxiedUrl})\n\n`,
          })
        }

        // Apply replacements in reverse order to preserve indices
        markerReplacements.sort((a, b) => b.start - a.start)
        for (const { start, end, replacement } of markerReplacements) {
          result.content = result.content.slice(0, start) + replacement + result.content.slice(end)
        }

        // 2) Fallback: normalized name-based matching for products without markers
        for (const product of result.products) {
          const productId = product.id
          if (processedProductIds.has(productId)) continue

          const rawUrl = product.image_url || ''
          if (!rawUrl) continue

          const proxiedUrl = proxyExternalImageUrl(rawUrl)

          const escapedUrl = proxiedUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const htmlImgRegex = new RegExp(`<img[^>]*src=["']${escapedUrl}["']`, 'i')
          const markdownImgRegex = new RegExp(`!\\[[^\\]]*\\]\\(${escapedUrl}\\)`, 'i')

          if (htmlImgRegex.test(result.content) || markdownImgRegex.test(result.content)) continue

          const productName = (product.name || '').trim()
          const normalizedName = productName.replace(/\s*\([^)]*\)\s*/g, '').trim()
          if (!normalizedName) continue

          // O texto do modelo NUNCA repete o nome comercial completo do catálogo
          // ("Sony FX3A Full-Frame Cinema Camera"); ele escreve o modelo
          // ("Sony FX3A") ou um sufixo. Casar pelo nome inteiro devolvia 0 fotos.
          // Ordem: nome completo -> nome sem parênteses -> codecs do modelo
          // (marca + código com dígitos) -> código puro, que é o mais preciso.
          const codecs = extractNameCodecs(normalizedName)
          const candidates = [productName, normalizedName, ...codecs]
          let nameMatch: RegExpExecArray | null = null
          let matchedTerm = ''
          for (const term of candidates) {
            const t = (term || '').trim()
            if (t.length < 3) continue
            if (t.length === 3 && !/\\d/.test(t)) continue
            const escapedName = t.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')
            // limite de palavra quando o termo termina em alfanumérico
            const tail = /[a-zA-Z0-9_]$/.test(t) ? '\\\\b' : ''
            const nameRegex = new RegExp(`\\\\b${escapedName}${tail}`, 'i')
            const m = nameRegex.exec(result.content)
            if (m) {
              nameMatch = m
              matchedTerm = t
              break
            }
          }
          if (!nameMatch) {
            console.log(
              `[IMG-FALLBACK] sem match no texto: id=${productId} name="${productName}" tentativas=${JSON.stringify(candidates.map((c: string) => (c || '').slice(0, 40)))}`,
            )
            continue
          }
          console.log(
            `[IMG-FALLBACK] match id=${productId} termo="${matchedTerm}" pos=${nameMatch.index}`,
          )

          let insertPos = nameMatch.index
          const beforeName = result.content.slice(0, nameMatch.index)
          const formatTokenMatch = beforeName.match(/(\\*{1,2}|#{1,4}\\s*)$/)
          if (formatTokenMatch) {
            insertPos = nameMatch.index - formatTokenMatch[0].length
          }
          const markdownImg = `\n\n![${productName}](${proxiedUrl})\n\n`
          result.content =
            result.content.slice(0, insertPos) + markdownImg + result.content.slice(insertPos)
        }
      }

      result.execution_id = execution_id
      console.log(
        `[ai-search] response: mode=${isHPMode ? 'HP' : 'PP'} full_search_results=${fullSearchResults.length} referenced=${referencedInternalProducts.length}`,
      )
      console.log(
        '[DEBUG FINAL] referenced_internal_products:',
        JSON.stringify(result.referenced_internal_products),
      )
      console.log(
        '[DEBUG FINAL] result.products IDs:',
        JSON.stringify(result.products?.map((p: any) => p.id)),
      )

      // DIAGNOSTICO (13/11/2026): declara o modelo que realmente respondeu.
      // O fallback do _callAIProvider é silencioso (continue quando a chave
      // falta ou a API recusa) e os logs da function vêm sem corpo, então
      // sem este campo não há como saber quem gerou a resposta.
      try {
        ;(result as any)._ai_provider = getLastProviderUsed()
      } catch (_) {}

      return new Response(JSON.stringify(result), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      })
    }

    interface ProductItem {
      id: string
      name: string
      manufacturer?: string
      category?: string
      price?: number
      variant?: string
    }

    function curateProducts(
      products: ProductItem[],
      intent: string,
      searchTerms: string[],
      query: string,
    ): { featured: ProductItem[]; cards: ProductItem[] } {
      if (!products || products.length === 0) {
        return { featured: [], cards: [] }
      }

      // ── Caso 1: COMPARAÇÃO ──
      if (intent === 'comparison' && searchTerms.length > 0) {
        const terms = searchTerms.map((t) => t.toLowerCase())
        const matched = products.filter((p) => {
          const name = (p.name || '').toLowerCase()
          const sku = (p.sku || '').toLowerCase()
          const manufacturer = (p.manufacturer || '').toLowerCase()
          const searchText = `${name} ${sku} ${manufacturer}`
          return terms.some((t) => searchText.includes(t))
        })
        if (matched.length > 0) {
          return { featured: matched, cards: matched }
        }
        return { featured: products.slice(0, 6), cards: products }
      }

      // ── Caso 2: ACESSÓRIO ──
      if (intent === 'accessory') {
        return { featured: products.slice(0, 4), cards: products }
      }

      // ── Caso 3: CATÁLOGO/GENÉRICA (ex: "câmera PTZ 4K") ──
      const featuredMap = new Map<string, ProductItem[]>()
      for (const p of products) {
        const mfr = p.manufacturer || 'Outros'
        if (!featuredMap.has(mfr)) featuredMap.set(mfr, [])
        if (featuredMap.get(mfr)!.length < 2) {
          featuredMap.get(mfr)!.push(p)
        }
      }
      const featured = Array.from(featuredMap.values()).flat()

      return { featured, cards: products }
    }

    function outOfScopeResponse(): Response {
      return new Response(
        JSON.stringify({
          content: OUT_OF_SCOPE_MESSAGE,
          confidence_level: 'high',
          referenced_internal_products: [],
          should_show_whatsapp_button: false,
          ai_referenced_count: 0,
          full_search_results: [],
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 },
      )
    }

    if (marketIntelligenceData.length > 0) {
      console.log(
        `[ai-search] No products found but ${marketIntelligenceData.length} MI articles available — generating MI-only response`,
      )
      const miProductLookup = new Map(miReferencedProducts.map((p: any) => [p.id, p]))
      cards = miReferencedProducts
      level1Products = miReferencedProducts
      contextForAI = {
        agentSettings,
        aiSettings,
        products: miReferencedProducts,
        manufacturerList,
        history,
        currentProductId: lastReferencedProductId,
        contextualProductData,
        productPagePrompt: productPagePrompt || undefined,
        currentProductContext: currentProductContext || undefined,
        imageProxyUrl: IMAGE_PROXY_URL,
        marketIntelligence: marketIntelligenceData,
      }
      aiResult = await generateResponse(query, contextForAI, undefined, supabase)
      const allMiProductIds = miReferencedProducts.map((p: any) => p.id)
      const miReferencedProductData = miReferencedProducts.map((p: any) => ({
        id: p.id,
        name: p.name,
        image_url: proxyExternalImageUrl(p.image_url || ''),
        price_usd: p.price_usd,
        price_brl: p.price_brl,
      }))
      return await persistAndReturn(
        {
          ...aiResult,
          referenced_internal_products: allMiProductIds,
          referenced_product_data: miReferencedProductData,
          ai_referenced_count: allMiProductIds.length,
          full_search_results: miReferencedProducts,
        },
        'market_intelligence',
      )
    }

    return new Response(
      JSON.stringify({
        content: 'Não encontrei resultados para sua busca. Tente reformular sua pergunta.',
        confidence_level: 'low',
        referenced_internal_products: [],
        should_show_whatsapp_button: false,
        ai_referenced_count: 0,
        full_search_results: [],
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 },
    )
  } catch (error: any) {
    console.error('[ERRO GLOBAL]', error)
    return new Response(
      JSON.stringify({
        error:
          'Falha ao processar a busca em todos os provedores ativos. Tente novamente em instantes.',
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500 },
    )
  }
})
