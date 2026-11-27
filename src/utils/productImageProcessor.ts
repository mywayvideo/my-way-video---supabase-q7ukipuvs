import { getProxiedImageUrl, proxyMarkdownImages, normalizeImageUrl } from '@/lib/image-proxy'
import {
  sanitizeHeadings,
  deduplicateAndLimitImages,
  enforceLayoutOrder,
} from '@/utils/image-layout'
import {
  escapeRegex,
  sanitizeEmptyHeadings,
  separateImagesFromHeadings,
  cleanHtmlImages,
  cleanBrokenMarkdownImages,
  fixMissingImageBangs,
  extractExistingImageUrls,
} from '@/utils/markdown-sanitizer'
import { extractModelCode, removeOrphanBoldMarkers } from '@/utils/markdown-cleanup'
import { debugLog, debugGroup, debugGroupEnd, safeLen } from '@/utils/debug-front'

export interface ProductImageInfo {
  name: string
  image_url?: string | null
  id?: string
}

const SUFIXOS_COMERCIAIS =
  /\s+(?:lens|battery|batteries|camera|charger|converter|teleconverter|adapter|memory\s+card)$/i

/**
 * Nome do catálogo sem o sufixo comercial do fim ("... Lens", "... Camera").
 * Serve só como termo extra de busca: o texto da IA escreve o modelo curto, e
 * sem isso o produto com sufixo no cadastro ficava sem foto.
 */
export function nameWithoutCommercialSuffix(name: string): string[] {
  const out: string[] = []
  let atual = normalizeProductName(name)
  for (let i = 0; i < 2; i++) {
    const proximo = atual.replace(SUFIXOS_COMERCIAIS, '').trim()
    if (proximo === atual || proximo.length < 6) break
    out.push(proximo)
    atual = proximo
  }
  return out
}

export function normalizeProductName(name: string): string {
  const normalized = name.replace(/(\s*\([^)]*\))+\s*$/i, '').trim()
  if (normalized !== name) {
    debugLog('normalizeProductName', `"${name}" → "${normalized}"`)
  }
  return normalized
}

function hasColorVariants(product: ProductImageInfo, allProducts: ProductImageInfo[]): boolean {
  if (!product.name) return false
  const normalized = normalizeProductName(product.name)
  if (normalized === product.name) return false
  return allProducts.some(
    (p) =>
      p.id !== product.id &&
      p.name &&
      normalizeProductName(p.name) === normalized &&
      p.name !== normalized,
  )
}

/**
 * Codecs pelos quais o modelo escreve o produto no texto.
 *
 * O catálogo guarda o nome comercial completo ("Sony FX3A Full-Frame Cinema
 * Camera"); a resposta usa o modelo ("Sony FX3A") ou só o código ("FX3A").
 * Sem isso, nem a foto entra nem o card "Produtos Mencionados" aparece.
 */
function extractNameCodecs(name: string): string[] {
  if (!name) return []
  const out: string[] = []
  const tokens = name.match(/[A-Za-z][A-Za-z0-9-]*\d[A-Za-z0-9-]*/g) || []
  const brandMatch = name.match(
    /^(Sony|Canon|Nikon|Panasonic|Blackmagic|DJI|Fujifilm|Sigma|Tamron|Zeiss|Rode|Sennheiser|Shure|Atomos|Aputure|Datavideo|E-Image|Laowa|SmallHD|Teradek|Hollyland|Godox)\b/i,
  )
  const brand = brandMatch ? brandMatch[1] : ''
  for (const t of tokens) {
    const clean = t.replace(/-$/, '')
    if (clean.length < 2) continue
    if (brand) out.push(`${brand} ${clean}`)
    if (/\d{2,}/.test(clean) || clean.length >= 3) out.push(clean)
  }
  const seen = new Set<string>()
  return out.filter((t) => {
    const k = t.toLowerCase()
    if (seen.has(k) || k.length < 3) return false
    seen.add(k)
    return true
  })
}

function isValidImageUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    if (!['http:', 'https:'].includes(parsed.protocol)) return false
    if (!parsed.hostname) return false
    return true
  } catch {
    return false
  }
}

function buildSearchRegex(term: string): RegExp {
  const escaped = escapeRegex(term)
  const lastChar = term[term.length - 1]
  if (/[a-zA-Z0-9_]/.test(lastChar)) {
    return new RegExp(`\\b${escaped}\\b`, 'i')
  }
  return new RegExp(`\\b${escaped}`, 'i')
}

/**
 * Pertence o id à família que o texto está descrevendo?
 *
 * O casamento é por nome, e "Sony FX5" casa DENTRO de "Sony FX5 Cinema Camera
 * with XLR Handle Unit". Resultado: o texto "**Sony FX5**" recebia a foto da
 * variante XLR (e depois, sem barra de seguimento, a da câmera base) em vez da
 * foto do produto daquela seção. Vale também para Canon EOS R10 x R100.
 *
 * Regra: um card vizinho da MESMA linha só pode ilustrar aquele título se o
 * primeiro código de modelo do título for igual ao do card, ou se o título
 * nomear o card explicitamente (o nome do card aparece no título).
 */
/** Título de comparativo cita mais de um produto: não é seção de nenhum. */
function comparisonTitle(line: string): boolean {
  return /compara(?:tivo)?|\bvs\.?\b|versus/i.test(line)
}

function variantMatchesTitle(cardCode: string, cardParagraph: string, titleText: string): boolean {
  const title = (titleText || '').trim()
  if (!title) return false
  if (comparisonTitle(title)) return false
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const normTitle = norm(title)
  const normPara = norm(cardParagraph)

  // Título do produto = começo do nome do card. O que sobra no card decide se é
  // variante: "with XLR Handle Unit" / "kit" / "bundle" indicam OUTRO produto.
  // Ex.: título "Sony FX5" ilustra "Sony FX5 Cinema Camera" (resto neutro), mas
  // NÃO ilustra "Sony FX5 Cinema Camera with XLR Handle Unit" (resto com "with").
  const VARIANT_WORDS = /\b(with|com|kit|bundle|includes?|inclus[oa]s?)\b|\+/
  if (normTitle === normPara) return true
  if (normPara.startsWith(normTitle + ' ')) {
    const resto = normPara.slice(normTitle.length).trim()
    return !VARIANT_WORDS.test(resto)
  }
  // título mais específico que o card: só vale se o extra do título for neutro
  if (normTitle.startsWith(normPara + ' ')) {
    const resto = normTitle.slice(normPara.length).trim()
    return !VARIANT_WORDS.test(resto)
  }
  return false
}

const SECTION_HEADING_RE = /an[áa]lise\s+por\s+produto|produtos?\s+mencionad|comparativo/i

/**
 * Título de PRODUTO mais próximo acima da linha, pulando tudo que não é título.
 *
 * A versão anterior subia só 8 linhas e parava no primeiro texto comum; numa
 * ficha com muitos bullets ela retornava "" ou o cabeçalho da seção ("### Análise
 * por Produto"), e a trava então bloqueava até o caso correto.
 */
function findTitleLineBefore(lines: string[], fromIdx: number): { idx: number; text: string } {
  for (let j = fromIdx - 1; j >= 0; j--) {
    const t = lines[j].trim()
    if (!t) continue
    if (IMG_TEST.test(t) || t.startsWith('|') || t.startsWith('-') || t.startsWith('* ')) continue
    if (HEADING_RE.test(t) || BOLD_TITLE_RE.test(t)) {
      // cabeçalho da seção não é título de produto
      if (SECTION_HEADING_RE.test(t) && !comparisonTitle(t)) return { idx: j, text: '' }
      return { idx: j, text: t }
    }
    // texto comum sem título de produto acima (ex.: parágrafo de introdução)
    return { idx: j, text: '' }
  }
  return { idx: -1, text: '' }
}

const HEADING_RE = /^#{1,6}\s+/
const IMG_TEST = /!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/
const IMG_URL_RE = /!\[[^\]]*\]\(([^)]+)\)/
const IMG_ALT_RE = /^!\[([^\]]*)\]/
const BOLD_TITLE_RE = /^\*\*[^*]+\*\*$/

function isTitleLine(trimmed: string): boolean {
  return HEADING_RE.test(trimmed) || BOLD_TITLE_RE.test(trimmed)
}

function scanExistingProductImages(
  content: string,
  products: ProductImageInfo[],
  existingUrls: Set<string>,
): Set<string> {
  const lines = content.split('\n')
  const illustratedIds = new Set<string>()

  for (const product of products) {
    if (!product?.id || !product?.name) continue
    const displayName = normalizeProductName(product.name) || product.name
    if (displayName.length < 3) continue

    const hasVariants = hasColorVariants(product, products)
    const searchTerms: string[] = [product.name]
    if (!hasVariants && displayName !== product.name) searchTerms.push(displayName)
    const modelCode = extractModelCode(product.name)
    if (!hasVariants && modelCode && modelCode.toLowerCase() !== displayName.toLowerCase()) {
      searchTerms.push(modelCode)
    }

    let found = false
    for (const term of searchTerms) {
      if (found) break
      if (!term || term.length < 3) continue
      const regex = buildSearchRegex(term)
      let inCodeBlock = false
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim()
        if (trimmed.startsWith('```')) {
          inCodeBlock = !inCodeBlock
          continue
        }
        if (inCodeBlock) continue
        if (!regex.test(lines[i])) continue
        const radius = 5
        const start = Math.max(0, i - radius)
        const end = Math.min(lines.length - 1, i + radius)
        for (let j = start; j <= end; j++) {
          const lineTrimmed = lines[j].trim()
          if (IMG_TEST.test(lineTrimmed)) {
            illustratedIds.add(product.id!)
            const imgMatch = lineTrimmed.match(IMG_URL_RE)
            if (imgMatch && imgMatch[1]) existingUrls.add(normalizeImageUrl(imgMatch[1]))
            found = true
            break
          }
        }
        if (found) break
      }
    }
  }

  if (illustratedIds.size > 0) {
    debugLog(
      'scanExistingProductImages',
      `illustratedCount=${illustratedIds.size} ids=[${[...illustratedIds].join(', ')}]`,
    )
  }
  return illustratedIds
}

function findFirstParagraphEnd(lines: string[], headingIdx: number): number {
  let i = headingIdx + 1
  while (i < lines.length && lines[i].trim() === '') i++
  if (i >= lines.length) return -1
  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (trimmed === '' || HEADING_RE.test(trimmed)) break
    i++
  }
  return i - 1
}

function hasImageNearby(lines: string[], centerIdx: number, radius: number): boolean {
  const start = Math.max(0, centerIdx - radius)
  const end = Math.min(lines.length - 1, centerIdx + radius)
  for (let i = start; i <= end; i++) {
    if (IMG_TEST.test(lines[i].trim())) return true
  }
  return false
}

function countSectionsMatchingName(lines: string[], name: string): number {
  if (!name || name.length < 3) return 0
  const regex = buildSearchRegex(name)
  let count = 0
  let inCodeBlock = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('```')) {
      inCodeBlock = !inCodeBlock
      continue
    }
    if (inCodeBlock) continue
    if (HEADING_RE.test(trimmed) && regex.test(trimmed)) count++
  }
  return count
}

function matchAndInsert(
  lines: string[],
  searchTerms: string[],
  proxiedUrl: string,
  displayName: string,
  productInsertMap: Map<string, number>,
  productId: string,
  cardCodec: string = '',
  cardParagraph: string = '',
): boolean {
  if (productInsertMap.has(productId)) {
    debugLog(
      'matchAndInsert:skipped',
      `productId=${productId} reason="product already in productInsertMap"`,
    )
    return false
  }

  for (const term of searchTerms) {
    if (!term || term.length < 3) continue
    const regex = buildSearchRegex(term)
    let inCodeBlock = false

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim()
      if (trimmed.startsWith('```')) {
        inCodeBlock = !inCodeBlock
        continue
      }
      if (inCodeBlock || IMG_TEST.test(trimmed) || trimmed.startsWith('|')) continue
      // título de comparativo cita os dois produtos: não é seção de produto
      if (comparisonTitle(trimmed)) continue
      if (!regex.test(lines[i])) continue
      if (HEADING_RE.test(trimmed)) {
        if (!variantMatchesTitle(cardCodec, cardParagraph, trimmed)) {
          debugLog(
            'matchAndInsert:variantMismatch',
            `heading="${trimmed.slice(0, 48)}" card="${displayName.slice(0, 48)}" -> pulado`,
          )
          continue
        }
        const paraEndIdx = findFirstParagraphEnd(lines, i)
        if (paraEndIdx >= 0) {
          lines.splice(paraEndIdx + 1, 0, '', `![${displayName}](${proxiedUrl})`, '')
          productInsertMap.set(productId, paraEndIdx + 2)
        } else {
          lines.splice(i + 1, 0, '', `![${displayName}](${proxiedUrl})`, '')
          productInsertMap.set(productId, i + 2)
        }
        return true
      }
    }

    inCodeBlock = false
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim()
      if (trimmed.startsWith('```')) {
        inCodeBlock = !inCodeBlock
        continue
      }
      // Título do produto em NEGRITO ("**Sony FX5**") é o alvo principal: antes
      // ele era pulado aqui e só sobrava a busca por linha comum.
      if (BOLD_TITLE_RE.test(trimmed) && regex.test(trimmed)) {
        if (!variantMatchesTitle(cardCodec, cardParagraph, trimmed)) {
          debugLog(
            'matchAndInsert:variantMismatch',
            `boldTitle="${trimmed.slice(0, 44)}" card="${displayName.slice(0, 44)}" -> pulado`,
          )
          continue
        }
        if (hasImageNearby(lines, i + 1, 2)) continue
        lines.splice(i + 1, 0, '', `![${displayName}](${proxiedUrl})`, '')
        productInsertMap.set(productId, i + 2)
        return true
      }
      if (
        inCodeBlock ||
        HEADING_RE.test(trimmed) ||
        IMG_TEST.test(trimmed) ||
        trimmed.startsWith('|')
      )
        continue
      if (!regex.test(lines[i])) continue
      if (i + 1 < lines.length && HEADING_RE.test(lines[i + 1].trim())) continue
      if (hasImageNearby(lines, i + 1, 2)) continue
      // Sem título de produto acima, a menção é introdução/rodapé: não é lugar
      // de foto. Com título, ele precisa ser da mesma família do card.
      // A imagem entra sempre no FIM DA LINHA. Inserir no índice do caractere
      // partia o nome quando ele aparecia no meio de uma frase: "... com o
      // carregador Sony BC-U1A para recarga ..." virava "Sony BC" + foto +
      // "-U1A".
      const tituloAcima = findTitleLineBefore(lines, i)
      if (!tituloAcima.text) {
        debugLog(
          'matchAndInsert:semTitulo',
          `line=${i} card="${displayName.slice(0, 44)}" reason="sem título de produto acima"`,
        )
        continue
      }
      if (!variantMatchesTitle(cardCodec, cardParagraph, tituloAcima.text)) {
        debugLog(
          'matchAndInsert:variantMismatch',
          `line=${i} title="${tituloAcima.text.slice(0, 44)}" card="${displayName.slice(0, 44)}" -> pulado`,
        )
        continue
      }
      lines.splice(i + 1, 0, '', `![${displayName}](${proxiedUrl})`, '')
      productInsertMap.set(productId, i + 2)
      return true
    }
  }
  return false
}

function insertImagesByName(
  content: string,
  products: ProductImageInfo[],
  insertedIds: Set<string>,
  existingUrls: Set<string>,
): string {
  const eligible = products
    .filter(
      (p) =>
        p?.id && p?.name && p?.image_url && isValidImageUrl(p.image_url) && !insertedIds.has(p.id),
    )
    .sort((a, b) => {
      const aName = normalizeProductName(a.name) || a.name
      const bName = normalizeProductName(b.name) || b.name
      return aName.length - bName.length
    })

  debugLog(
    'insertImagesByName:start',
    `inputLen=${safeLen(content)} totalProducts=${products.length} eligible=${eligible.length} alreadyInserted=${insertedIds.size}`,
  )

  if (!eligible.length) {
    debugLog('insertImagesByName:end', 'no eligible products')
    return content
  }

  const lines = content.split('\n')
  const matchedIds = new Set<string>()
  const usedUrls = new Set<string>(existingUrls)
  const productInsertMap = new Map<string, number>()

  for (const product of eligible) {
    if (matchedIds.has(product.id!)) {
      debugLog(
        'insertImagesByName:skipped',
        `name="${product.name}" id=${product.id} reason="already matched by id"`,
      )
      continue
    }
    if (productInsertMap.has(product.id!)) {
      debugLog(
        'insertImagesByName:skipped',
        `name="${product.name}" id=${product.id} reason="already in productInsertMap"`,
      )
      continue
    }

    const hasVariants = hasColorVariants(product, products)
    const displayName = hasVariants
      ? product.name
      : normalizeProductName(product.name) || product.name

    debugLog(
      'insertImagesByName:normalizedName',
      `original="${product.name}" normalized="${displayName}" id=${product.id}`,
    )

    if (displayName.length < 3) {
      debugLog(
        'insertImagesByName:skipped',
        `name="${product.name}" reason="displayName too short (${displayName.length})" url=${product.image_url}`,
      )
      continue
    }

    if (!hasVariants && displayName !== product.name) {
      const sectionCount = countSectionsMatchingName(lines, displayName)
      if (sectionCount > 1) {
        debugLog(
          'insertImagesByName:skipped',
          `name="${product.name}" displayName="${displayName}" reason="normalized name matches ${sectionCount} sections, ambiguous"`,
        )
        continue
      }
    }

    const proxiedUrl = getProxiedImageUrl(product.image_url) || product.image_url!
    const normalizedProxied = normalizeImageUrl(proxiedUrl)
    const normalizedOriginal = normalizeImageUrl(product.image_url || '')

    if (
      usedUrls.has(normalizedProxied) ||
      (normalizedOriginal && usedUrls.has(normalizedOriginal))
    ) {
      debugLog(
        'insertImagesByName:skipped',
        `name="${product.name}" displayName="${displayName}" reason="URL already used (normalized)" originalUrl=${product.image_url} proxiedUrl=${proxiedUrl}`,
      )
      continue
    }

    // O texto do modelo usa o código ("Sony FX3A"), não o nome comercial
    // completo do catálogo. Sem os codecs, nada casa e a foto não entra.
    const searchTerms: string[] = [product.name]
    if (!hasVariants && displayName !== product.name) searchTerms.push(displayName)
    const modelCode = extractModelCode(product.name)
    if (!hasVariants && modelCode && modelCode.toLowerCase() !== displayName.toLowerCase()) {
      searchTerms.push(modelCode)
    }
    for (const codec of extractNameCodecs(displayName)) {
      if (!searchTerms.some((s) => s.toLowerCase() === codec.toLowerCase())) searchTerms.push(codec)
    }
    // O catálogo nomeia o item com sufixo comercial ("... GM OSS II Lens") e o
    // texto escreve só o modelo. Sem a versão sem sufixo o termo não casa e o
    // produto fica sem foto — era o caso do FE 70-200mm f/2.8 GM OSS II.
    for (const variedade of nameWithoutCommercialSuffix(displayName)) {
      if (!searchTerms.some((s) => s.toLowerCase() === variedade.toLowerCase()))
        searchTerms.push(variedade)
    }

    const inserted = matchAndInsert(
      lines,
      searchTerms,
      proxiedUrl,
      displayName,
      productInsertMap,
      product.id!,
      (extractNameCodecs(displayName)[0] || '').toLowerCase(),
      displayName.toLowerCase(),
    )

    if (inserted) {
      usedUrls.add(normalizedProxied)
      if (normalizedOriginal) usedUrls.add(normalizedOriginal)
      insertedIds.add(product.id!)
      matchedIds.add(product.id!)
      const lineIdx = productInsertMap.get(product.id!)
      debugLog(
        'insertImagesByName:matched',
        `name="${displayName}" originalName="${product.name}" id=${product.id} proxiedUrl=${proxiedUrl} lineIndex=${lineIdx}`,
      )
    } else {
      debugLog(
        'insertImagesByName:notMatched',
        `name="${product.name}" displayName="${displayName}" originalUrl=${product.image_url} proxiedUrl=${proxiedUrl} reason="product name not found in content"`,
      )
    }
  }

  const unmatched = eligible.filter((p) => !matchedIds.has(p.id!))
  debugLog(
    'insertImagesByName:end',
    `matched=${matchedIds.size} unmatched=${unmatched.length} matchedIds=[${[...matchedIds].join(', ')}] unmatchedNames=[${unmatched.map((p) => normalizeProductName(p.name) || p.name).join(', ')}]`,
  )
  return lines.join('\n')
}

function finalAntiDuplicateSweep(content: string, products: ProductImageInfo[]): string {
  const lines = content.split('\n')

  const fullNameToProductId = new Map<string, string>()
  const normalizedNameToProductIds = new Map<string, string[]>()
  const productIdToNormalizedName = new Map<string, string>()
  for (const p of products) {
    if (!p?.id || !p?.name) continue
    fullNameToProductId.set(p.name.toLowerCase(), p.id)
    const normalized = normalizeProductName(p.name) || p.name
    const normLower = normalized.toLowerCase()
    if (!normalizedNameToProductIds.has(normLower)) {
      normalizedNameToProductIds.set(normLower, [])
    }
    normalizedNameToProductIds.get(normLower)!.push(p.id)
    productIdToNormalizedName.set(p.id, normLower)
  }

  const productImageLines = new Map<string, number[]>()
  const linesToRemove = new Set<number>()
  let removedCount = 0
  let inCodeBlock = false
  let lastHeadingText = ''
  const sectionSeenNormalized = new Set<string>()
  let sectionHasValidImage = false
  let sectionIndisponivelLines: number[] = []

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('```')) {
      inCodeBlock = !inCodeBlock
      continue
    }
    if (inCodeBlock) continue

    if (isTitleLine(trimmed)) {
      lastHeadingText = trimmed
      sectionSeenNormalized.clear()
      sectionHasValidImage = false
      sectionIndisponivelLines = []
    }

    if (trimmed.startsWith('|')) continue

    const imgMatch = trimmed.match(IMG_ALT_RE)
    if (!imgMatch) continue

    const alt = (imgMatch[1] || '').replace(/^PRODUCT_IMAGE:/, '').trim()
    let matchedProductId: string | null = null

    if (alt) {
      matchedProductId = fullNameToProductId.get(alt.toLowerCase()) || null
      if (!matchedProductId) {
        const ids = normalizedNameToProductIds.get(alt.toLowerCase())
        if (ids && ids.length === 1) matchedProductId = ids[0]
      }
    }

    if (!matchedProductId && lastHeadingText) {
      const headingLower = lastHeadingText.toLowerCase()
      const headingClean = headingLower
        .replace(/^#{1,6}\s+/, '')
        .replace(/^\*\*|\*\*$/g, '')
        .trim()
      for (const [name, id] of fullNameToProductId) {
        if (name.length >= 3 && (headingLower.includes(name) || headingClean.includes(name))) {
          matchedProductId = id
          break
        }
      }
      if (!matchedProductId) {
        for (const [name, ids] of normalizedNameToProductIds) {
          if (
            name.length >= 3 &&
            ids.length === 1 &&
            (headingLower.includes(name) ||
              headingClean.includes(name) ||
              name.includes(headingClean))
          ) {
            matchedProductId = ids[0]
            break
          }
        }
      }
      if (!matchedProductId) {
        for (const p of products) {
          if (!p?.id || !p?.name) continue
          const modelCode = extractModelCode(p.name)
          if (
            modelCode &&
            modelCode.length >= 3 &&
            headingClean.includes(modelCode.toLowerCase())
          ) {
            const normName = (normalizeProductName(p.name) || p.name).toLowerCase()
            const ids = normalizedNameToProductIds.get(normName)
            if (ids && ids.length === 1) {
              matchedProductId = ids[0]
              break
            }
          }
        }
      }
    }

    if (matchedProductId) {
      const normName = productIdToNormalizedName.get(matchedProductId)
      if (normName) {
        if (sectionSeenNormalized.has(normName)) {
          linesToRemove.add(i)
          const lineContent = lines[i].trim().substring(0, 100)
          debugLog(
            'finalAntiDuplicateSweep:removedSectionDupe',
            `productId=${matchedProductId} normalized="${normName}" lineIndex=${i} content="${lineContent}"`,
          )
          removedCount++
          continue
        }
        sectionSeenNormalized.add(normName)
      }

      if (!sectionHasValidImage) {
        sectionHasValidImage = true
        for (const idx of sectionIndisponivelLines) {
          if (!linesToRemove.has(idx)) {
            linesToRemove.add(idx)
            const lc = lines[idx].trim().substring(0, 100)
            debugLog(
              'finalAntiDuplicateSweep:removedUnavailablePlaceholder',
              `lineIndex=${idx} content="${lc}"`,
            )
            removedCount++
          }
        }
        sectionIndisponivelLines = []
      }

      if (!productImageLines.has(matchedProductId)) {
        productImageLines.set(matchedProductId, [])
      }
      productImageLines.get(matchedProductId)!.push(i)
    } else if (/indispon[ií]vel/i.test(alt)) {
      if (sectionHasValidImage) {
        linesToRemove.add(i)
        const lineContent = lines[i].trim().substring(0, 100)
        debugLog(
          'finalAntiDuplicateSweep:removedUnavailablePlaceholder',
          `lineIndex=${i} content="${lineContent}"`,
        )
        removedCount++
        continue
      } else {
        sectionIndisponivelLines.push(i)
      }
    }
  }

  for (const [productId, indices] of productImageLines) {
    if (indices.length > 1) {
      for (let k = 1; k < indices.length; k++) {
        if (linesToRemove.has(indices[k])) continue
        linesToRemove.add(indices[k])
        const lineContent = lines[indices[k]].trim().substring(0, 100)
        debugLog(
          'finalAntiDuplicateSweep:removed',
          `productId=${productId} lineIndex=${indices[k]} content="${lineContent}"`,
        )
        removedCount++
      }
    }
  }

  if (removedCount === 0) {
    debugLog('finalAntiDuplicateSweep', 'no duplicates found')
    return content
  }

  debugLog(
    'finalAntiDuplicateSweep',
    `removedCount=${removedCount} products=[${[...productImageLines.entries()]
      .filter(([, v]) => v.length > 1)
      .map(([k]) => k)
      .join(', ')}]`,
  )
  const result = lines.filter((_, i) => !linesToRemove.has(i))
  return result.join('\n').replace(/\n{3,}/g, '\n\n')
}

function scanMentionedProducts(content: string, products: ProductImageInfo[]): string[] {
  const lines = content.split('\n')
  const mentionedIds: string[] = []

  for (const product of products) {
    if (!product?.id || !product?.name) continue
    const displayName = normalizeProductName(product.name) || product.name
    if (displayName.length < 3) continue

    const hasVariants = hasColorVariants(product, products)
    const searchTerms: string[] = [product.name]
    if (!hasVariants && displayName !== product.name) searchTerms.push(displayName)
    const modelCode = extractModelCode(product.name)
    if (!hasVariants && modelCode && modelCode.toLowerCase() !== displayName.toLowerCase()) {
      searchTerms.push(modelCode)
    }

    for (const codec of extractNameCodecs(displayName)) {
      if (!searchTerms.some((s) => s.toLowerCase() === codec.toLowerCase())) searchTerms.push(codec)
    }

    let found = false
    for (const term of searchTerms) {
      if (found) break
      if (!term || term.length < 3) continue
      const regex = buildSearchRegex(term)
      let inCodeBlock = false
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed.startsWith('```')) {
          inCodeBlock = !inCodeBlock
          continue
        }
        if (inCodeBlock) continue
        if (regex.test(line)) {
          found = true
          break
        }
      }
    }

    if (found) {
      mentionedIds.push(product.id)
    }
  }

  if (mentionedIds.length > 0) {
    debugLog(
      'scanMentionedProducts',
      `mentionedCount=${mentionedIds.length} ids=[${mentionedIds.join(', ')}]`,
    )
  }
  return mentionedIds
}

export interface ProcessProductImagesResult {
  content: string
  insertedProductIds: string[]
  mentionedProductIds: string[]
}

export function processProductImages(
  content: string,
  products: ProductImageInfo[],
): ProcessProductImagesResult {
  if (!content) return { content, insertedProductIds: [], mentionedProductIds: [] }

  const uniqueProducts: ProductImageInfo[] = []
  const seenIds = new Set<string>()
  for (const p of products) {
    if (p?.id && !seenIds.has(p.id)) {
      seenIds.add(p.id)
      uniqueProducts.push(p)
    }
  }
  const dedupRemoved = products.length - uniqueProducts.length
  if (dedupRemoved > 0) {
    debugLog(
      'processProductImages:deduplication',
      `removed=${dedupRemoved} before=${products.length} after=${uniqueProducts.length}`,
    )
  }
  const dedupedProducts = uniqueProducts

  debugGroup(
    'processProductImages',
    `inputLen=${safeLen(content)} products=${dedupedProducts.length}`,
  )
  debugLog(
    'processProductImages:input',
    `products=[${dedupedProducts.map((p) => `${p.name || '?'}(${p.id || '?'})`).join(', ')}]`,
  )

  let processed = fixMissingImageBangs(content)
  debugLog('processProductImages:fixMissingImageBangs', `outputLen=${safeLen(processed)}`)

  processed = cleanHtmlImages(processed)
  debugLog('processProductImages:cleanHtmlImages', `outputLen=${safeLen(processed)}`)

  processed = cleanBrokenMarkdownImages(processed)
  debugLog('processProductImages:cleanBrokenMarkdownImages', `outputLen=${safeLen(processed)}`)

  processed = sanitizeEmptyHeadings(processed)
  debugLog('processProductImages:sanitizeEmptyHeadings', `outputLen=${safeLen(processed)}`)

  processed = sanitizeHeadings(processed)
  debugLog('processProductImages:sanitizeHeadings', `outputLen=${safeLen(processed)}`)

  const productMap = new Map<string, ProductImageInfo>()
  for (const p of dedupedProducts) {
    if (p?.id && p?.image_url) productMap.set(p.id, p)
  }

  const existingUrls = extractExistingImageUrls(processed)
  const existingNormalizedUrls = new Set<string>([...existingUrls].map((u) => normalizeImageUrl(u)))
  const preScannedIds = scanExistingProductImages(
    processed,
    dedupedProducts,
    existingNormalizedUrls,
  )
  const processedPlaceholderIds = new Set<string>()
  const insertedIds = new Set<string>(preScannedIds)
  debugLog(
    'processProductImages:preScan',
    `preScannedIds=${preScannedIds.size} ids=[${[...preScannedIds].join(', ')}]`,
  )
  debugLog(
    'processProductImages:existingUrls',
    `count=${existingUrls.size} urls=[${[...existingUrls].slice(0, 10).join(', ')}]`,
  )

  processed = processed.replace(
    /<!--\s*PRODUCT(?:_IMAGE)?:([0-9a-fA-F-]{36})\s*-->/g,
    (_match, uuid: string, offset: number) => {
      if (processedPlaceholderIds.has(uuid)) {
        debugLog(
          'processProductImages:placeholderDuplicateRemoved',
          `type=HTML_COMMENT uuid=${uuid} reason="duplicate placeholder"`,
        )
        return ''
      }
      processedPlaceholderIds.add(uuid)
      if (insertedIds.has(uuid)) {
        debugLog(
          'processProductImages:placeholderAlreadyInserted',
          `type=HTML_COMMENT uuid=${uuid} reason="product already in insertedIds from pre-scan"`,
        )
        return ''
      }
      const product = productMap.get(uuid)
      if (!product || !product.image_url || !isValidImageUrl(product.image_url)) {
        debugLog(
          'processProductImages:placeholderNotFound',
          `type=HTML_COMMENT uuid=${uuid} reason="product not in map, no image_url, or invalid URL"`,
        )
        return ''
      }
      const normalizedOriginal = normalizeImageUrl(product.image_url)
      if (existingNormalizedUrls.has(normalizedOriginal)) {
        debugLog(
          'processProductImages:placeholderImageAlreadyPresent',
          `type=HTML_COMMENT uuid=${uuid} reason="image already in content"`,
        )
        insertedIds.add(uuid)
        return ''
      }
      const proxiedUrl = getProxiedImageUrl(product.image_url) || product.image_url
      existingNormalizedUrls.add(normalizedOriginal)
      existingNormalizedUrls.add(normalizeImageUrl(proxiedUrl))
      insertedIds.add(uuid)
      const displayName = normalizeProductName(product.name) || product.name
      const lineStart = processed.lastIndexOf('\n', offset) + 1
      const lineEnd = processed.indexOf('\n', offset)
      const line = processed.substring(lineStart, lineEnd === -1 ? processed.length : lineEnd)
      if (line.trim().startsWith('|')) {
        debugLog(
          'processProductImages:placeholderReplaced',
          `type=HTML_COMMENT uuid=${uuid} name="${displayName}" context=table`,
        )
        return `![PRODUCT_IMAGE:${displayName}](${proxiedUrl})`
      }
      debugLog(
        'processProductImages:placeholderReplaced',
        `type=HTML_COMMENT uuid=${uuid} name="${displayName}" context=block`,
      )
      return `\n\n![PRODUCT_IMAGE:${displayName}](${proxiedUrl})\n`
    },
  )

  processed = processed.replace(
    /\[PRODUCT:([0-9a-fA-F-]{36})\]/g,
    (_match, uuid: string, offset: number) => {
      if (processedPlaceholderIds.has(uuid)) {
        debugLog(
          'processProductImages:placeholderDuplicateRemoved',
          `type=PRODUCT_TAG uuid=${uuid} reason="duplicate placeholder"`,
        )
        return ''
      }
      processedPlaceholderIds.add(uuid)
      if (insertedIds.has(uuid)) {
        debugLog(
          'processProductImages:placeholderAlreadyInserted',
          `type=PRODUCT_TAG uuid=${uuid} reason="product already in insertedIds from pre-scan"`,
        )
        return ''
      }
      const product = productMap.get(uuid)
      if (!product || !product.image_url || !isValidImageUrl(product.image_url)) {
        debugLog(
          'processProductImages:placeholderNotFound',
          `type=PRODUCT_TAG uuid=${uuid} reason="product not in map, no image_url, or invalid URL"`,
        )
        return ''
      }
      const normalizedOriginal = normalizeImageUrl(product.image_url)
      if (existingNormalizedUrls.has(normalizedOriginal)) {
        debugLog(
          'processProductImages:placeholderImageAlreadyPresent',
          `type=PRODUCT_TAG uuid=${uuid} reason="image already in content"`,
        )
        insertedIds.add(uuid)
        return ''
      }
      const proxiedUrl = getProxiedImageUrl(product.image_url) || product.image_url
      existingNormalizedUrls.add(normalizedOriginal)
      existingNormalizedUrls.add(normalizeImageUrl(proxiedUrl))
      insertedIds.add(uuid)
      const displayName = normalizeProductName(product.name) || product.name
      const lineStart = processed.lastIndexOf('\n', offset) + 1
      const lineEnd = processed.indexOf('\n', offset)
      const line = processed.substring(lineStart, lineEnd === -1 ? processed.length : lineEnd)
      if (line.trim().startsWith('|')) {
        debugLog(
          'processProductImages:placeholderReplaced',
          `type=PRODUCT_TAG uuid=${uuid} name="${displayName}" context=table`,
        )
        return `![PRODUCT_IMAGE:${displayName}](${proxiedUrl})`
      }
      debugLog(
        'processProductImages:placeholderReplaced',
        `type=PRODUCT_TAG uuid=${uuid} name="${displayName}" context=block`,
      )
      return `\n\n![PRODUCT_IMAGE:${displayName}](${proxiedUrl})\n`
    },
  )

  debugLog(
    'processProductImages:afterPlaceholders',
    `insertedIds=${insertedIds.size} contentLen=${safeLen(processed)}`,
  )

  processed = separateImagesFromHeadings(processed)
  debugLog('processProductImages:separateImagesFromHeadings', `outputLen=${safeLen(processed)}`)

  const imgCountBeforeInsert = (processed.match(/!\[/g) || []).length
  processed = insertImagesByName(processed, dedupedProducts, insertedIds, existingNormalizedUrls)
  const imgCountAfterInsert = (processed.match(/!\[/g) || []).length
  debugLog(
    'processProductImages:insertImagesByName',
    `beforeImgs=${imgCountBeforeInsert} afterImgs=${imgCountAfterInsert} insertedIds=${insertedIds.size}`,
  )

  for (const p of dedupedProducts) {
    if (p?.id && !insertedIds.has(p.id) && p?.image_url) {
      const proxied = getProxiedImageUrl(p.image_url) || p.image_url
      debugLog(
        'processProductImages:imageNotInserted',
        `name="${p.name}" id=${p.id} originalUrl=${p.image_url} proxiedUrl=${proxied}`,
      )
    }
  }

  const imgCountBeforeDedup = (processed.match(/!\[/g) || []).length
  processed = deduplicateAndLimitImages(processed)
  const imgCountAfterDedup = (processed.match(/!\[/g) || []).length
  debugLog(
    'processProductImages:deduplicateAndLimitImages',
    `beforeImgs=${imgCountBeforeDedup} afterImgs=${imgCountAfterDedup} removed=${imgCountBeforeDedup - imgCountAfterDedup}`,
  )

  processed = enforceLayoutOrder(processed)
  debugLog('processProductImages:enforceLayoutOrder', `outputLen=${safeLen(processed)}`)

  processed = sanitizeHeadings(processed)
  debugLog('processProductImages:sanitizeHeadingsFinal', `outputLen=${safeLen(processed)}`)

  processed = proxyMarkdownImages(processed)
  debugLog('processProductImages:proxyMarkdownImages', `outputLen=${safeLen(processed)}`)

  processed = removeOrphanBoldMarkers(processed)
  debugLog('processProductImages:removeOrphanBoldMarkers', `outputLen=${safeLen(processed)}`)

  const imgCountBeforeSweep = (processed.match(/!\[/g) || []).length
  processed = finalAntiDuplicateSweep(processed, dedupedProducts)
  const imgCountAfterSweep = (processed.match(/!\[/g) || []).length
  debugLog(
    'processProductImages:finalAntiDuplicateSweep',
    `beforeImgs=${imgCountBeforeSweep} afterImgs=${imgCountAfterSweep} removed=${imgCountBeforeSweep - imgCountAfterSweep}`,
  )

  const finalImgCount = (processed.match(/!\[/g) || []).length
  const finalH3Count = (processed.match(/^###\s/gm) || []).length
  debugLog(
    'processProductImages:final',
    `contentLen=${safeLen(processed)} images=${finalImgCount} h3Headings=${finalH3Count}`,
  )

  for (const p of dedupedProducts) {
    if (!p?.name) continue
    const name = normalizeProductName(p.name) || p.name
    const h3Regex = new RegExp(`^###\\s+.*${escapeRegex(name)}`, 'im')
    const hasH3 = h3Regex.test(processed)
    if (hasH3) {
      debugLog('processProductImages:greenHeadingFound', `name="${name}"`)
    } else {
      const allHeadings = processed.match(/^#{1,6}\s+.+$/gm) || []
      const closest = allHeadings.find((h: string) => {
        const firstWord = name.toLowerCase().split(/\s+/)[0]
        return Boolean(firstWord && firstWord.length > 2 && h.toLowerCase().includes(firstWord))
      })
      debugLog(
        'processProductImages:greenHeadingMissing',
        `name="${name}" closestHeading="${closest || 'none'}"`,
      )
    }
  }

  const mentionedProductIds = scanMentionedProducts(processed, dedupedProducts)
  debugLog(
    'processProductImages:mentioned',
    `mentionedIds=${mentionedProductIds.length} ids=[${mentionedProductIds.join(', ')}]`,
  )

  debugGroupEnd()
  return { content: processed, insertedProductIds: [...insertedIds], mentionedProductIds }
}
