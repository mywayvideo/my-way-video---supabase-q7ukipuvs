/**
 * Sanitização da URL de origem do produto (B&H).
 *
 * Por que existe (26/11/2026): a URL de um item da B&H terminada em sufixo de
 * aba faz o site servir OUTRO bloco da página. Em 24/11 a URL terminada em
 * `/add-on-savings` fez o extrator gravar US$ 181.038 numa câmera de US$ 1.298 —
 * o bloco da página era de add-on de garantia, não do produto.
 *
 * A regra: o extrator só pode receber a URL CANÔNICA do produto. Se o usuário
 * colar uma URL com sufixo de aba, o cadastro remove o sufixo e avisa qual URL
 * foi usada, em vez de deixar a extração correr no bloco errado.
 */

/** Sufixos de aba da B&H que trocam o bloco servido pela página. */
const BH_TAB_SUFFIXES = [
  'add-on-savings',
  'specs',
  'qa',
  'accessories',
  'reviews',
  'print',
  'overview',
  'compatibility',
  'questions-answers',
  'reviews-ratings',
  'in-the-box',
  'details',
]

export type SanitizedSourceUrl = {
  /** URL que pode ir para a extração. */
  url: string
  /** true quando algum sufixo de aba foi removido. */
  changed: boolean
  /** sufixo removido, quando houve. */
  removed: string | null
}

/**
 * Remove o `/<aba>` do fim da URL e a barra final. Não toca em query string,
 * exceto quando ela é só `?` — a B&H usa `/c/product/1234K` como canônica.
 */
export function sanitizeSourceUrl(raw: string): SanitizedSourceUrl {
  const original = String(raw ?? '').trim()
  if (!original) return { url: '', changed: false, removed: null }

  let url = original
  let removed: string | null = null

  // Separa a query antes de mexer no path: `?sku=123` não é sufixo de aba.
  const qIndex = url.indexOf('?')
  const path = qIndex === -1 ? url : url.slice(0, qIndex)
  const query = qIndex === -1 ? '' : url.slice(qIndex)

  const trimmedPath = path.replace(/\/+$/, '')
  const segments = trimmedPath.split('/')
  const last = (segments[segments.length - 1] || '').toLowerCase()

  if (BH_TAB_SUFFIXES.includes(last)) {
    removed = segments.pop() || last
    url = segments.join('/')
  } else {
    url = trimmedPath
  }

  if (query && query !== '?') url += query

  return { url, changed: url !== original, removed }
}

/** Só a URL, para uso em serviços que não precisam do diagnóstico. */
export function canonicalSourceUrl(raw: string): string {
  return sanitizeSourceUrl(raw).url
}
