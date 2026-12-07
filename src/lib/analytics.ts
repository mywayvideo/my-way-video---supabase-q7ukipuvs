/**
 * analytics.ts — eventos do GA4 que o objetivo do site exige medir.
 *
 * POR QUE EXISTE
 * A tag do GA4 (G-X9L69KGD27) está no index.html e registra só page_view,
 * scroll, first_visit e session_start. Medido em 07/12/2026: os quatro números
 * do objetivo (sessões orgânicas, % por termo técnico, termos no top 10,
 * recorrência) não têm como ser lidos sem os eventos abaixo — em especial o
 * termo buscado, que é o que separa "busca por marca" de "busca por termo
 * técnico".
 *
 * REGRAS
 * 1. Nunca quebra a página: se o gtag não existir (bloqueador de anúncio,
 *    navegação privada, script recusado), a função só não faz nada.
 * 2. Nunca envia dado pessoal: sem e-mail, sem nome de cliente, sem token.
 * 3. O termo de busca vai como parâmetro do evento, não como page_view — assim
 *    o relatório consegue agrupar N2 sem inflar contagem de página.
 */

type GtagFn = (...args: unknown[]) => void

function gtag(): GtagFn | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { gtag?: GtagFn; dataLayer?: unknown[] }
  return typeof w.gtag === 'function' ? w.gtag : null
}

function enviar(evento: string, parametros: Record<string, unknown> = {}) {
  const g = gtag()
  if (!g) return
  try {
    g('event', evento, parametros)
  } catch {
    /* medição nunca derruba a tela */
  }
}

/** normaliza o termo: minúsculo, sem acento, sem espaço sobrando */
export function normalizarTermo(termo: string): string {
  return (termo || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * busca_interna — toda busca do cliente no site (barra do topo, página de
 * busca ou consultor de IA). É o evento que alimenta o N2: com ele dá para
 * dizer qual fatia das buscas é por termo técnico e não por marca.
 */
export function eventoBuscaInterna(
  origem: 'topo' | 'pagina_busca' | 'consultor_ia',
  termo: string,
  resultados?: number,
) {
  enviar('busca_interna', {
    origem_busca: origem,
    termo_busca: normalizarTermo(termo).slice(0, 100),
    resultados: typeof resultados === 'number' ? resultados : undefined,
  })
}

/** ver_produto — abertura da página de um produto (mede interesse real) */
export function eventoVerProduto(
  produto: { id?: string; name?: string; category?: unknown; sku?: string | null },
  origem?: string,
) {
  if (!produto) return
  const categoria =
    typeof produto.category === 'string'
      ? produto.category
      : (produto.category as { name?: string } | null)?.name
  enviar('ver_produto', {
    produto_id: produto.id,
    produto_nome: (produto.name || '').slice(0, 120),
    produto_categoria: categoria || '(sem categoria)',
    produto_sku: produto.sku || undefined,
    origem,
  })
}

/**
 * pedido_consulta — o cliente levantou a mão: clicou em consultar especialista,
 * falar no WhatsApp, pedir orçamento ou preencher o formulário de contato.
 * É o evento mais valioso do site, porque é o que vira conversa comercial.
 */
export function eventoPedidoConsulta(
  canal: 'whatsapp' | 'consultor' | 'orcamento' | 'formulario',
  contexto?: Record<string, unknown>,
) {
  enviar('pedido_consulta', { canal, ...contexto })
}
