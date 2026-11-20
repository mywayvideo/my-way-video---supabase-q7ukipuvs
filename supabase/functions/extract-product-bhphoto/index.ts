import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2.39.3'

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, x-supabase-client-platform, apikey, content-type',
}

/**
 * Nº mínimo de pares (Especificação | Detalhes) para considerar a ficha COMPLETA.
 * Abaixo disso a extração é tratada como falha: nunca devolver ficha vazia como sucesso.
 */
const MIN_SPEC_PAIRS = 5

/** Tentativas máximas de raspagem por URL. Falhando as 3, a function devolve ERRO. */
const MAX_ATTEMPTS = 3

const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' }

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: jsonHeaders })

/* ------------------------------------------------------------------ */
/*  Pares chave/valor da ficha técnica (formato tolerante)             */
/* ------------------------------------------------------------------ */

const CLEAN_VAL = (v: unknown): string => {
  if (v === null || v === undefined) return ''
  return String(v)
    .replace(/\r/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** Normaliza rótulo/valor para comparação (sem acento, sem pontuação, minúsculo). */
const normLabel = (v: unknown): string =>
  String(v ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')

/** Converte a tabela markdown devolvida em pares. */
const parseMarkdownTable = (text: string): Array<[string, string]> => {
  const out: Array<[string, string]> = []
  for (const line of text.split('\n')) {
    const raw = line.trim()
    if (!raw.startsWith('|')) continue
    if (/^\|[\s:\-|]+\|?$/.test(raw)) continue // separador |---|---|
    const cells = raw
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split(/(?<!\\)\|/)
      .map((c) => c.replace(/\\\|/g, '|').trim())
    if (cells.length === 0) continue
    const key = cells[0] ?? ''
    const value = cells.slice(1).join(' | ')
    if (normLabel(key) === 'especificacao' || normLabel(key) === 'spec') continue // cabeçalho
    if (key === '' && value === '') continue
    out.push([key, value])
  }
  return out
}

/**
 * Extrai pares (rótulo, valor) de qualquer formato que o LLM devolva:
 * array de objetos, objeto simples, string JSON, tabela markdown ou texto livre.
 */
const extractPairs = (raw: unknown): Array<[string, string]> => {
  if (raw === null || raw === undefined) return []

  if (typeof raw === 'string') {
    const s = raw.trim()
    if (!s) return []
    if (s.startsWith('|')) return parseMarkdownTable(s)
    if (s[0] === '[' || s[0] === '{') {
      try {
        return extractPairs(JSON.parse(s))
      } catch {
        // não é JSON: cai no texto livre abaixo
      }
    }
    // texto livre: "Chave: valor" por linha
    return s
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line): [string, string] => {
        const m = line.match(/^([^:]{2,60}):\s*(.+)$/)
        return m ? [m[1].replace(/^[-*\s]+/, ''), m[2]] : ['', line]
      })
  }

  if (Array.isArray(raw)) {
    const out: Array<[string, string]> = []
    for (const item of raw) {
      if (item && typeof item === 'object') {
        const low: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
          low[normLabel(k)] = v
        }
        const label =
          low['especificacao'] ??
          low['spec'] ??
          low['label'] ??
          low['name'] ??
          low['chave'] ??
          low['key'] ??
          ''
        const value =
          low['detalhes'] ?? low['detalhe'] ?? low['value'] ?? low['valor'] ?? low['details'] ?? ''
        if (label !== '' || value !== '') out.push([String(label), String(value)])
      } else if (item !== null && item !== undefined && String(item).trim() !== '') {
        out.push(['', String(item)])
      }
    }
    return out
  }

  if (typeof raw === 'object') {
    return Object.entries(raw as Record<string, unknown>).map(([k, v]) => [
      k,
      v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''),
    ])
  }

  return []
}

/** Contagem de pares utilizáveis (é o critério de completude). */
const countSpecPairs = (raw: unknown): number =>
  extractPairs(raw).filter(([a, b]) => CLEAN_VAL(a) !== '' || CLEAN_VAL(b) !== '').length

/** Monta a tabela markdown padrão do catálogo (TechnicalInfoModal espera tabela). */
const buildTable = (pares: Array<[string, string]>): string => {
  const validos = pares.filter(([a, b]) => CLEAN_VAL(a) !== '' || CLEAN_VAL(b) !== '')
  if (validos.length === 0) return ''
  const largA = Math.min(Math.max(12, ...validos.map(([a]) => CLEAN_VAL(a).length), 13), 42)
  const largB = Math.min(Math.max(10, ...validos.map(([, b]) => CLEAN_VAL(b).length), 8), 70)
  return [
    `| ${'Especificação'.padEnd(largA)} | ${'Detalhes'.padEnd(largB)} |`,
    `|${'-'.repeat(largA + 2)}|${'-'.repeat(largB + 2)}|`,
    ...validos.map(([a, b]) => `| ${CLEAN_VAL(a).padEnd(largA)} | ${CLEAN_VAL(b).padEnd(largB)} |`),
  ].join('\n')
}

/**
 * technical_info em TABELA MARKDOWN.
 *
 * O schema pede string, mas o LLM às vezes devolve array/objeto JSON; gravado cru o
 * TechnicalInfoModal não reconhece tabela e cai no formatObjectToMarkdown (lista).
 */
const toTechnicalInfoTable = (raw: unknown): string => {
  if (typeof raw === 'string' && raw.trim().startsWith('|')) return raw.trim()
  return buildTable(extractPairs(raw))
}

/**
 * Acrescenta linhas de campos estruturados (Bateria, Slot de Mídia, Montagem, Peso do Pacote)
 * que hoje se perdem dentro de uma string única. Não duplica rótulo já existente na tabela.
 */
const appendStructuredRows = (
  table: string,
  extras: Array<[string, string]>,
): { table: string; added: string[] } => {
  const existentes = parseMarkdownTable(table)
  const rotulos = new Set(existentes.map(([a]) => normLabel(a)))
  const valores = new Set(existentes.map(([, b]) => normLabel(b)).filter(Boolean))
  const novos: Array<[string, string]> = []
  for (const [label, value] of extras) {
    const v = CLEAN_VAL(value)
    if (!v) continue
    if (rotulos.has(normLabel(label))) continue
    // já existe uma linha com este mesmo valor? não duplica
    if (valores.has(normLabel(v))) continue
    novos.push([label, v])
  }
  if (novos.length === 0) return { table, added: [] }
  const base = existentes.length > 0 ? existentes : []
  return { table: buildTable([...base, ...novos]), added: novos.map(([a]) => a) }
}

/* ------------------------------------------------------------------ */
/*  SKU: sufixo de cor da B&H (ILCE6700K/B)                            */
/* ------------------------------------------------------------------ */

const normalizeSkuKey = (raw: unknown): string =>
  typeof raw === 'string'
    ? raw
        .toUpperCase()
        .replace(/^MFR\s*#\s*/i, '')
        .replace(/[^A-Z0-9]/g, '')
    : ''

/**
 * Chaves de comparação do SKU. A B&H acrescenta segmento de cor/finish depois de "/"
 * (ex.: "ILCE6700K/B" para o nosso "ILCE6700K"). Comparamos:
 *  - a chave completa (ILCE6700KB)
 *  - a chave base sem o último segmento de 1-3 alfanuméricos (ILCE6700K)
 * Não usamos prefixo arbitrário: "ILCE6700" NÃO casa com "ILCE6700K/B" (kit ≠ corpo).
 */
const skuKeys = (raw: unknown): string[] => {
  const full = normalizeSkuKey(raw)
  if (!full) return []
  const keys = [full]
  const str = String(raw).trim()
  const segments = str.split(/[/]/).filter((s) => s.trim() !== '')
  if (segments.length > 1) {
    const last = segments[segments.length - 1].replace(/[^A-Za-z0-9]/g, '')
    if (last.length > 0 && last.length <= 3) {
      const base = normalizeSkuKey(segments.slice(0, -1).join(''))
      if (base && base !== full) keys.push(base)
    }
  }
  return keys
}

const skuMatches = (candidate: unknown, target: unknown): boolean => {
  const candKeys = skuKeys(candidate)
  const targetKeys = skuKeys(target)
  if (candKeys.length === 0 || targetKeys.length === 0) return false
  return candKeys.some((c) => targetKeys.includes(c))
}

/** SKU canônico: descarta o sufixo de cor da B&H mantendo o resto intacto. */
const canonicalSku = (raw: unknown): string => {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .trim()
    .replace(/^mfr\s*#\s*/i, '')
    .trim()
  if (!cleaned) return ''
  const segments = cleaned.split('/')
  if (segments.length > 1) {
    const last = segments[segments.length - 1].replace(/[^A-Za-z0-9]/g, '')
    if (last.length > 0 && last.length <= 3) return segments.slice(0, -1).join('/').trim()
  }
  return cleaned
}

/* ------------------------------------------------------------------ */
/*  Peso: Package Weight em LIBRAS                                     */
/* ------------------------------------------------------------------ */

/**
 * `products.weight` está em LIBRAS (LBS_TO_KG_RATIO no pricing-engine).
 * B&H devolve "3.1 lb", "1.4 lb (0.64 kg)", "0.64 kg".
 * Regra: se houver valor em lb na string, usa ELE (nunca converter o número que
 * acompanha o kg). Só converte quando a única unidade for kg.
 */
const parseWeightLb = (raw: unknown): string => {
  if (raw === null || raw === undefined) return ''
  const s = String(raw).toLowerCase()
  const lbMatch = s.match(/([\d.,]+)\s*(?:lb|lbs|pound|pounds)\b/)
  if (lbMatch) {
    const num = parseFloat(lbMatch[1].replace(/,/g, ''))
    if (!isNaN(num) && num > 0) return num.toFixed(2)
  }
  const kgMatch = s.match(/([\d.,]+)\s*(?:kg|kgs|kilogram|kilograms)\b/)
  if (kgMatch) {
    const num = parseFloat(kgMatch[1].replace(/,/g, ''))
    if (!isNaN(num) && num > 0) return (num * 2.20462).toFixed(2)
  }
  const bare = s.match(/([\d.,]+)/)
  if (bare) {
    const num = parseFloat(bare[1].replace(/,/g, ''))
    if (!isNaN(num) && num > 0) return num.toFixed(2)
  }
  return ''
}

/* ------------------------------------------------------------------ */
/*  Firecrawl                                                          */
/* ------------------------------------------------------------------ */

const SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    sku: { type: 'string' },
    manufacturer: { type: 'string' },
    price_usa: { type: 'string' },
    description: { type: 'string' },
    technical_info: { type: 'string' },
    weight: { type: 'string' },
    dimensions: { type: 'string' },
    battery_system: { type: 'string' },
    media_slot: { type: 'string' },
    lens_mount: { type: 'string' },
    package_weight_lb: { type: 'string' },
    image_url: { type: 'string' },
    category: { type: 'string' },
    is_discontinued: { type: 'boolean' },
    stock: { type: 'string' },
  },
  required: ['name'],
}

const EXTRACTION_PROMPT = [
  "Extract the product name, sku (prefer the Manufacturer's code, e.g. MFR # over the store's internal SKU), manufacturer name, price in USD (only numbers), description (Extract the main product description and any visible bullet points),",
  "technical_info (Locate the 'Specs' or 'Specifications' tab container in the HTML. Capture the ENTIRE key-value pair list from the technical data table, every row, in the order it appears. If 'Specs' tab is not found, leave this field empty),",
  "weight (CRITICAL: extract ONLY 'Package Weight' from the 'Packaging Info' block within the 'Specs' tab, keeping the unit shown. Ignore general physical specifications weight),",
  "dimensions (CRITICAL: extract ONLY 'Box Dimensions (LxWxH)' from the 'Packaging Info' block within the 'Specs' tab. Ignore general physical dimensions. Remove trailing quotes or inch symbols),",
  "battery_system (CRITICAL: the battery type/model this product uses, exactly as written in the spec table, e.g. 'Sony NP-FZ100' or 'NP-FZ100'. Empty if the product does not use a battery),",
  "media_slot (CRITICAL: the memory card slots, e.g. '2x CFexpress Type A / SD'. Empty if the product has no card slot),",
  "lens_mount (CRITICAL: the lens mount, e.g. 'Sony E', 'Canon RF', 'ARRI PL'. Empty if it is not an interchangeable-lens body),",
  "package_weight_lb (CRITICAL: same value as weight, the 'Package Weight' from 'Packaging Info', numeric only. If the page shows pounds use that number; if it shows only kilograms convert to pounds using 1 kg = 2.20462 lb. Empty if not found),",
  'main image URL, category, whether it is discontinued, and stock availability.',
  'NEVER invent a specification. If a field is not on the page, return it empty.',
].join(' ')

type Attempt = {
  ok: boolean
  reason: string
  data: Record<string, any> | null
  pairs: number
}

const scrapeOnce = async (
  url: string,
  token: string,
  attempt: number,
): Promise<{ attempt: Attempt; retryable: boolean; httpStatus: number; error?: string }> => {
  const res = await fetch('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url,
      // maxAge: 0 força raspagem nova (sem cache do Firecrawl), para a mesma URL
      // devolver o mesmo conteúdo em chamadas seguidas.
      maxAge: 0,
      waitFor: 1200,
      timeout: 45000,
      onlyMainContent: true,
      formats: [{ type: 'json', schema: SCHEMA, prompt: EXTRACTION_PROMPT }],
    }),
  })

  if (res.status === 429) {
    return {
      attempt: { ok: false, reason: 'limite de requisicoes', data: null, pairs: 0 },
      retryable: false,
      httpStatus: 429,
      error: 'Limite de requisicoes atingido. Tente novamente em alguns minutos.',
    }
  }

  if (!res.ok) {
    const errorText = await res.text().catch(() => '')
    console.error(
      `[extract-product] tentativa ${attempt}: Firecrawl HTTP ${res.status} — ${errorText.slice(0, 400)}`,
    )
    return {
      attempt: { ok: false, reason: `http ${res.status}`, data: null, pairs: 0 },
      retryable: res.status >= 500 || res.status === 408 || res.status === 402,
      httpStatus: res.status,
    }
  }

  const payload = await res.json().catch(() => null)
  if (!payload || !payload.success || !payload.data) {
    return {
      attempt: { ok: false, reason: 'resposta vazia do firecrawl', data: null, pairs: 0 },
      retryable: true,
      httpStatus: 502,
    }
  }

  const data = (payload.data.json || {}) as Record<string, any>
  const pairs = countSpecPairs(data.technical_info)
  const hasName = typeof data.name === 'string' && data.name.trim().length > 0

  if (!hasName) {
    return {
      attempt: { ok: false, reason: 'sem nome', data, pairs },
      retryable: true,
      httpStatus: 200,
    }
  }
  if (pairs < MIN_SPEC_PAIRS) {
    return {
      attempt: { ok: false, reason: `apenas ${pairs} pares de especificacao`, data, pairs },
      retryable: true,
      httpStatus: 200,
    }
  }

  return {
    attempt: { ok: true, reason: 'ok', data, pairs },
    retryable: false,
    httpStatus: 200,
  }
}

/* ------------------------------------------------------------------ */

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Método não permitido.' }, 405)
  }

  let url = ''

  try {
    const body = await req.json()
    url = body.url
    console.log(`[extract-product] Started extraction for URL: ${url}`)

    if (!url || typeof url !== 'string' || !url.startsWith('http')) {
      return jsonResponse({ error: 'URL invalida. Use um link valido.' }, 400)
    }

    const firecrawlToken = Deno.env.get('FIRECRAWL_API_KEY')
    if (!firecrawlToken) {
      console.error('[extract-product] Missing FIRECRAWL_API_KEY environment variable.')
      return jsonResponse({ error: 'Chave de API do Firecrawl nao configurada.' }, 500)
    }

    /* ---------------- Raspagem com validação e retry ---------------- */

    let best: Attempt | null = null
    let lastReason = 'sem resposta'
    let hardError: { status: number; error: string } | null = null

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let result
      try {
        result = await scrapeOnce(url, firecrawlToken, attempt)
      } catch (err: any) {
        console.error(`[extract-product] tentativa ${attempt} falhou na chamada:`, err?.message)
        lastReason = `falha de rede: ${err?.message || 'desconhecida'}`
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, 800 * attempt))
          continue
        }
        break
      }

      if (result.error) {
        return jsonResponse({ error: result.error }, result.httpStatus)
      }

      if (result.attempt.data && (!best || result.attempt.pairs > best.pairs)) {
        best = result.attempt
      }
      if (result.attempt.ok) {
        console.log(
          `[extract-product] tentativa ${attempt} OK — ${result.attempt.pairs} pares de especificacao`,
        )
        best = result.attempt
        break
      }

      lastReason = result.attempt.reason
      console.warn(`[extract-product] tentativa ${attempt}/${MAX_ATTEMPTS} invalida: ${lastReason}`)
      if (!result.retryable) {
        hardError = { status: 502, error: 'Nao foi possivel extrair dados da pagina.' }
        break
      }
      if (attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 800 * attempt))
      }
    }

    if (hardError) {
      return jsonResponse({ error: hardError.error }, hardError.status)
    }

    // Nenhuma tentativa válida: devolve ERRO. Nunca ficha vazia como sucesso.
    if (!best || !best.ok) {
      console.error(
        `[extract-product] ${MAX_ATTEMPTS} tentativas sem ficha completa para ${url}. Ultimo motivo: ${lastReason}`,
      )
      return jsonResponse(
        {
          error:
            `A pagina da B&H foi lida ${MAX_ATTEMPTS} vezes e nao devolveu a ficha tecnica completa ` +
            `(${lastReason}; minimo de ${MIN_SPEC_PAIRS} especificacoes). ` +
            'Nada foi gravado. Tente novamente em alguns minutos ou cadastre a ficha manualmente.',
          incomplete: true,
          attempts: MAX_ATTEMPTS,
          reason: lastReason,
        },
        422,
      )
    }

    const extractedData = best.data as Record<string, any>

    /* ---------------- Normalização dos campos ---------------- */

    const name = String(extractedData.name || '').trim()

    const skuBhRaw = typeof extractedData.sku === 'string' ? extractedData.sku.trim() : ''
    let sku = canonicalSku(skuBhRaw)

    let price_usa = ''
    if (extractedData.price_usa) {
      price_usa = String(extractedData.price_usa).replace(/[^0-9.]/g, '')
    }

    let description =
      typeof extractedData.description === 'string'
        ? extractedData.description
        : extractedData.description
          ? JSON.stringify(extractedData.description)
          : ''

    let technical_info: unknown = extractedData.technical_info || ''

    let weight = parseWeightLb(extractedData.weight)
    if (!weight && extractedData.package_weight_lb) {
      weight = parseWeightLb(extractedData.package_weight_lb)
    }

    let dimensions = typeof extractedData.dimensions === 'string' ? extractedData.dimensions : ''
    dimensions = dimensions.replace(/['"]+$/g, '').trim()

    const image_url = typeof extractedData.image_url === 'string' ? extractedData.image_url : ''
    let category = typeof extractedData.category === 'string' ? extractedData.category : ''
    let manufacturer =
      typeof extractedData.manufacturer === 'string' ? extractedData.manufacturer : ''

    const battery_system =
      typeof extractedData.battery_system === 'string' ? extractedData.battery_system.trim() : ''
    const media_slot =
      typeof extractedData.media_slot === 'string' ? extractedData.media_slot.trim() : ''
    const lens_mount =
      typeof extractedData.lens_mount === 'string' ? extractedData.lens_mount.trim() : ''

    const is_discontinued =
      extractedData.is_discontinued === true ||
      String(extractedData.is_discontinued).toLowerCase() === 'true'
        ? 'true'
        : 'false'

    let stock = ''
    if (extractedData.stock) {
      const stockMatch = String(extractedData.stock).match(/(\d+)/)
      if (stockMatch) stock = stockMatch[1]
    }

    console.log(
      `[extract-product] Raw extracted: Name: ${name}, SKU: ${sku}, Price: ${price_usa}, ` +
        `pares: ${best.pairs}, bateria: ${battery_system || '-'}`,
    )

    /* ---------------- Formatação/ tradução assistida ---------------- */

    const rawPairs = extractPairs(technical_info)
    const rawPairCount = rawPairs.filter(
      ([a, b]) => CLEAN_VAL(a) !== '' || CLEAN_VAL(b) !== '',
    ).length

    const apiKey = Deno.env.get('OPENAI_API_KEY')
    if (apiKey && (description || rawPairCount > 0)) {
      try {
        console.log('[extract-product] Calling OpenAI for formatting...')
        let contentStr = ''
        if (description) contentStr += `Description: ${description.substring(0, 1500)}\n\n`
        if (rawPairCount > 0) contentStr += `Specs: ${buildTable(rawPairs).substring(0, 6000)}\n\n`
        if (category) contentStr += `Category: ${category}\n\n`
        if (manufacturer) contentStr += `Manufacturer: ${manufacturer}`

        const llmRes = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            temperature: 0,
            messages: [
              {
                role: 'system',
                content: `You are a professional technical cataloger for My Way Business.
TASK: translate and clean the technical data of a B&H product page.
RULES:
- technical_info: a Markdown table. Translate labels and values to Portuguese (PT-BR).
- NEVER drop a row: the output table MUST contain every specification given in the input, in the same order.
- Do NOT summarize. Do NOT invent rows. Do NOT add rows that are not in the input.
- CLEANING: Remove marketing fluff, store ads, and shipping availability text.
- OUTPUT: a JSON object with keys: "description", "technical_info", "category", "manufacturer".`,
              },
              { role: 'user', content: contentStr },
            ],
            response_format: { type: 'json_object' },
          }),
        })

        if (llmRes.ok) {
          const llmData = await llmRes.json()
          let parsed: any = null
          try {
            parsed = JSON.parse(llmData.choices?.[0]?.message?.content || '{}')
          } catch {
            parsed = null
          }
          if (parsed) {
            const llmPairs = countSpecPairs(parsed.technical_info)
            // Só aceita a versão traduzida se ela NÃO perdeu linhas (tolerância de 10%).
            if (rawPairCount === 0 || llmPairs >= Math.ceil(rawPairCount * 0.9)) {
              if (parsed.technical_info) technical_info = parsed.technical_info
              if (parsed.description) description = String(parsed.description)
              if (parsed.category) category = String(parsed.category)
              if (parsed.manufacturer) manufacturer = String(parsed.manufacturer)
              console.log(`[extract-product] OpenAI formatting ok (${llmPairs} pares)`)
            } else {
              console.warn(
                `[extract-product] OpenAI devolveu ${llmPairs} pares < ${rawPairCount} da extracao: mantida a ficha original sem tradução.`,
              )
            }
          }
        } else {
          const llmErr = await llmRes.text()
          console.error(`[extract-product] OpenAI error status: ${llmRes.status}, body: ${llmErr}`)
        }
      } catch (e: any) {
        console.error('[extract-product] LLM Formatting exception:', e.message)
      }
    }

    /* ---------------- Ficha final ---------------- */

    let table = toTechnicalInfoTable(technical_info)
    const merged = appendStructuredRows(table, [
      ['Bateria', battery_system],
      ['Slot de Midia', media_slot],
      ['Montagem da Lente', lens_mount],
      ['Peso do Pacote (lb)', weight],
    ])
    table = merged.table

    const finalPairs = countSpecPairs(table)
    if (finalPairs < MIN_SPEC_PAIRS) {
      console.error(
        `[extract-product] Ficha final com ${finalPairs} pares (< ${MIN_SPEC_PAIRS}) para ${url} — devolvendo erro.`,
      )
      return jsonResponse(
        {
          error:
            'A ficha tecnica montada ficou incompleta. Nada foi gravado. Tente novamente ou cadastre manualmente.',
          incomplete: true,
          reason: `ficha com ${finalPairs} especificacoes`,
        },
        422,
      )
    }

    if (description.length > 5000) description = description.substring(0, 5000)

    /* ---------------- Categoria ---------------- */

    let category_id = ''
    let manufacturer_id: string | null = null
    let existing_product_id: string | null = null
    const extracted_brand = manufacturer

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''

    if (supabaseUrl && supabaseKey) {
      const supabase = createClient(supabaseUrl, supabaseKey)

      if (category) {
        try {
          const { data: dbCategories, error: dbErr } = await supabase
            .from('categories')
            .select('id, name')
          if (dbErr) {
            console.error(`[extract-product] Error querying categories: ${dbErr.message}`)
          } else if (dbCategories && dbCategories.length > 0) {
            const catNameLower = String(category).toLowerCase()
            const matchedCategory = dbCategories.find(
              (c: any) =>
                catNameLower.includes(c.name.toLowerCase()) ||
                c.name.toLowerCase().includes(catNameLower),
            )
            if (matchedCategory) category_id = matchedCategory.id
          }
        } catch (e: any) {
          console.error('[extract-product] Error fetching categories from DB:', e.message)
        }
      }

      if (extracted_brand) {
        try {
          const { data: dbMfgs, error: dbErr } = await supabase
            .from('manufacturers')
            .select('id, name')
            .ilike('name', `%${extracted_brand}%`)
            .limit(1)
          if (dbErr) {
            console.error(`[extract-product] Error querying manufacturers: ${dbErr.message}`)
          } else if (dbMfgs && dbMfgs.length > 0) {
            manufacturer_id = dbMfgs[0].id
          }
        } catch (e: any) {
          console.error('[extract-product] Error fetching manufacturers from DB:', e.message)
        }
      }

      // SKU: aceita o sufixo de cor da B&H (ILCE6700K/B) e adota o SKU do cadastro.
      if (sku) {
        try {
          const root = skuKeys(sku).pop() || normalizeSkuKey(sku)
          if (root.length >= 3) {
            const { data: candidatos, error: skuErr } = await supabase
              .from('products')
              .select('id, sku, name')
              .ilike('sku', `%${root.slice(0, 10)}%`)
              .limit(50)
            if (skuErr) {
              console.error(`[extract-product] Error querying skus: ${skuErr.message}`)
            } else if (candidatos && candidatos.length > 0) {
              const hit = candidatos.find((c: any) => skuMatches(skuBhRaw || sku, c.sku))
              if (hit) {
                existing_product_id = hit.id
                sku = String(hit.sku || sku)
                console.log(
                  `[extract-product] SKU conciliado com o cadastro: B&H "${skuBhRaw}" -> "${sku}" (${hit.id})`,
                )
              }
            }
          }
        } catch (e: any) {
          console.error('[extract-product] Error matching SKU:', e.message)
        }
      }
    }

    const result = {
      source_url: url,
      name,
      sku,
      sku_bh_raw: skuBhRaw,
      existing_product_id,
      price_cost: '',
      price_usa,
      price_brl: '',
      stock,
      category_id,
      category,
      manufacturer_id,
      extracted_brand,
      description,
      weight,
      dimensions,
      battery_system,
      media_slot,
      lens_mount,
      package_weight_lb: weight,
      image_url,
      ncm: '',
      is_special: 'false',
      technical_info: table,
      is_discontinued,
      partial_data: false,
      extraction_attempts: best.pairs,
    }

    console.log(
      `[extract-product] Extraction complete. ${best.pairs} pares, ${finalPairs} na ficha. SKU ${sku || name}`,
    )
    return jsonResponse(result, 200)
  } catch (error: any) {
    console.error(`[extract-product] Unhandled error for URL ${url}:`, error.message, error.stack)
    return jsonResponse({ error: 'Nao foi possivel acessar a pagina informada.' }, 500)
  }
})
