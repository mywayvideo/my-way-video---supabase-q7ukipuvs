import { debugLog } from '@/utils/debug-front'
import { normalizeImageUrl } from '@/lib/image-proxy'

const HEADING_RE = /^#{1,6}\s+/
const IMG_LINE_RE = /^!\[([^\]]*)\]\(([^)]+)\)$/
const BOLD_TITLE_RE = /^\*\*[^*]+\*\*$/

function isTitleLine(trimmed: string): boolean {
  return HEADING_RE.test(trimmed) || BOLD_TITLE_RE.test(trimmed)
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Texto do título sem marcadores, para comparar com o texto alternativo da imagem. */
function titleText(line: string): string {
  return normalize(
    line.trim().replace(HEADING_RE, '').replace(/^\*\*/, '').replace(/\*\*$/, '').trim(),
  )
}

function findImageInsertionPoint(section: string[]): number {
  let pos = 0
  while (pos < section.length && section[pos].trim() === '') pos++
  if (pos < section.length) {
    while (pos < section.length) {
      const t = section[pos].trim()
      if (t === '' || isTitleLine(t) || IMG_LINE_RE.test(t)) break
      pos++
    }
  }
  return pos
}

/**
 * Fixa a foto do produto na posição ÚNICA e determinística: uma linha de imagem
 * imediatamente ABAIXO do título do próprio produto, e no máximo uma por título.
 *
 * Antes a imagem era movida para CIMA do título. Em markdown isso a coloca no
 * bloco ANTERIOR: a foto do produto seguinte aparecia dentro da ficha do produto
 * anterior e o produto dono ficava sem foto — era o layout trocado relatado.
 *
 * Regra por imagem:
 *  1. o título "dono" é o que casa com o texto alternativo da imagem;
 *  2. sem casamento exato, aceita prefixo/contenção (nome abreviado pela IA);
 *  3. sem dono identificado, a imagem NÃO é tocada — nunca inventar destino;
 *  4. duas imagens para o mesmo dono: a primeira vale e a outra sai (antes elas
 *     se empilhavam na seção errada).
 */
function placeImagesInOwnSection(lines: string[]): string[] {
  const titles = lines
    .map((l, j) => (isTitleLine(l.trim()) ? { idx: j, text: titleText(l) } : null))
    .filter((t): t is { idx: number; text: string } => t !== null && t.text.length > 2)

  if (!titles.length) return lines

  const findOwner = (alt: string): { idx: number; text: string } | null =>
    titles.find((x) => x.text === alt) ||
    titles.find((x) => alt.startsWith(x.text)) ||
    titles.find((x) => x.text.length > 4 && alt.includes(x.text)) ||
    titles.find((x) => alt.length > 4 && x.text.includes(alt)) ||
    null

  // 1ª passada: quem é dono de cada imagem, na ordem do documento
  const ownerByLine = new Map<number, string>()
  const firstForOwner = new Map<string, string>() // título -> linha da imagem
  let semDono = 0
  let duplicadas = 0

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].trim().match(IMG_LINE_RE)
    if (!m) continue
    const alt = normalize(m[1] || '')
    if (alt.length < 3) continue
    const dono = findOwner(alt)
    if (!dono) {
      semDono++
      continue
    }
    if (firstForOwner.has(dono.text)) {
      ownerByLine.set(i, dono.text)
      duplicadas++
      continue
    }
    firstForOwner.set(dono.text, lines[i].trim())
    ownerByLine.set(i, dono.text)
  }

  if (!ownerByLine.size) {
    debugLog('placeImagesInOwnSection', `nada a mover semDono=${semDono}`)
    return lines
  }

  // 2ª passada: monta o documento com cada foto ABAIXO do seu título
  const out: string[] = []
  const colocados = new Set<string>()

  for (let i = 0; i < lines.length; i++) {
    // a imagem sai da posição antiga; linhas em branco sobrando são colapsadas no fim
    if (ownerByLine.has(i)) continue
    out.push(lines[i])
    const t = lines[i].trim()
    if (!isTitleLine(t)) continue
    const key = titleText(lines[i])
    const imgLine = firstForOwner.get(key)
    if (!imgLine || colocados.has(key)) continue
    colocados.add(key)
    out.push(imgLine, '')
  }

  debugLog(
    'placeImagesInOwnSection',
    `colocadas=${colocados.size} duplicadasRemovidas=${duplicadas} semDono=${semDono} linhas=${out.length}`,
  )
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
}

export function sanitizeHeadings(content: string): string {
  return content.replace(/^#{1,6}\s*$/gm, '').replace(/\n{3,}/g, '\n\n')
}

export function deduplicateAndLimitImages(content: string): string {
  const lines = content.split('\n')
  const seenUrls = new Set<string>()
  const result: string[] = []
  let inCodeBlock = false
  const keptImages: string[] = []
  const removedDupes: string[] = []
  let totalImages = 0

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('```')) {
      inCodeBlock = !inCodeBlock
      result.push(lines[i])
      continue
    }
    if (inCodeBlock || trimmed.startsWith('|')) {
      result.push(lines[i])
      continue
    }
    if (HEADING_RE.test(trimmed)) {
      result.push(lines[i])
      continue
    }
    const imgMatch = trimmed.match(IMG_LINE_RE)
    if (imgMatch) {
      totalImages++
      const url = imgMatch[2]
      const normalizedUrl = normalizeImageUrl(url)
      if (seenUrls.has(normalizedUrl)) {
        removedDupes.push(url)
        if (result.length > 0 && result[result.length - 1].trim() === '') result.pop()
        if (i + 1 < lines.length && lines[i + 1].trim() === '') i++
        continue
      }
      seenUrls.add(normalizedUrl)
      keptImages.push(url)
    }
    result.push(lines[i])
  }

  debugLog(
    'deduplicateAndLimitImages',
    `totalImages=${totalImages} kept=${keptImages.length} removedDuplicates=${removedDupes.length} beforeLines=${lines.length} afterLines=${result.length}`,
  )

  return result.join('\n')
}

export function enforceLayoutOrder(content: string): string {
  const lines = content.split('\n')
  const result: string[] = []
  let i = 0
  let inCodeBlock = false

  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('```')) {
      inCodeBlock = !inCodeBlock
      result.push(lines[i])
      i++
      continue
    }
    if (inCodeBlock || !isTitleLine(trimmed)) {
      result.push(lines[i])
      i++
      continue
    }
    result.push(lines[i])
    i++
    const section: string[] = []
    while (i < lines.length) {
      const s = lines[i].trim()
      if (s.startsWith('```') || isTitleLine(s)) break
      section.push(lines[i])
      i++
    }
    // A imagem do produto fica no COMEÇO da seção dela (antes do nome/preço).
    let imgIdx = -1
    for (let j = 0; j < section.length; j++) {
      if (IMG_LINE_RE.test(section[j].trim())) {
        imgIdx = j
        break
      }
    }
    if (imgIdx > 1) {
      const img = section[imgIdx]
      section.splice(imgIdx, 1)
      if (imgIdx < section.length && section[imgIdx].trim() === '') section.splice(imgIdx, 1)
      const pos = findImageInsertionPoint(section)
      section.splice(pos, 0, img, '')
    }
    result.push(...section)
  }

  const posicionadas = placeImagesInOwnSection(result)
  return posicionadas.join('\n').replace(/\n{3,}/g, '\n\n')
}
