// @ts-nocheck
import React, { useEffect, useRef, useMemo } from 'react'
import { Sparkles, CheckCircle2, AlertTriangle, AlertCircle, ShoppingCart } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useCart } from '@/hooks/useCart'
import MarkdownWithTables from '@/components/MarkdownWithTables'
import { ReferencedProducts } from '@/components/ReferencedProducts'

import { AILoader } from '@/components/AI/AILoader'
import { processProductImages, type ProductImageInfo } from '@/utils/productImageProcessor'
import { getProxiedImageUrl } from '@/lib/image-proxy'
import { debugLog, debugGroup, debugGroupEnd, safeLen } from '@/utils/debug-front'
import { useWhatsappNumber } from '@/hooks/use-whatsapp'

interface Product {
  id: string
  name: string
  description?: string
  price_usd?: number
  image_url?: string
}

interface AIResult {
  message?: string
  content?: string
  confidence_level?: 'high' | 'medium' | 'low'
  referenced_internal_products?: Product[]
  should_show_whatsapp_button?: boolean
  whatsapp_reason?: string
  is_intermediate?: boolean
  products?: any[]
}

interface AISearchResultsProps {
  isLoading: boolean
  result?: AIResult | null
  error?: string | null
  className?: string
  isAdmin?: boolean
}

export function AISearchResults({
  isLoading,
  result,
  error,
  className,
  isAdmin,
}: AISearchResultsProps) {
  const { addItem } = useCart()
  const { openWhatsapp } = useWhatsappNumber()
  const containerRef = useRef<HTMLDivElement>(null)
  const prevLoadingRef = useRef(isLoading)

  useEffect(() => {
    if (
      (isLoading && !prevLoadingRef.current) ||
      (!isLoading && prevLoadingRef.current && result)
    ) {
      setTimeout(() => {
        containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 150)
    }
    prevLoadingRef.current = isLoading
  }, [isLoading, result])

  const productImages = useMemo(() => {
    if (!result) return []
    const images: ProductImageInfo[] = []

    debugGroup('AISearchResults:productImages', `resultContentLen=${safeLen(result.content)}`)

    // O backend devolve referenced_internal_products como LISTA DE STRINGS (ids),
    // não como objetos. Ler só `refs` deixava images=[] e nenhuma foto inline.
    // Fonte correta: `products` (que traz name + image_url) + refs objetos,
    // se algum dia voltarem como objeto.
    const refs = result.referenced_internal_products || []
    const grounded = (result as any).products || []
    const refObjects = refs.filter((r: any) => typeof r === 'object' && r !== null)
    const refIdSet = new Set(refs.filter((r: any) => typeof r === 'string').map((r: string) => r))

    debugLog(
      'AISearchResults:sources',
      `refs=${refs.length} (objetos=${refObjects.length}, ids=${refIdSet.size}) products=${grounded.length}`,
    )

    const seen = new Set<string>()
    const push = (item: any, source: string) => {
      if (!item || typeof item !== 'object') return
      const id = item.id
      if (!id || seen.has(id)) return
      const name = item.name
      const imageUrl = item.image_url || item.imageUrl
      if (!name || !imageUrl) {
        debugLog(
          'AISearchResults:skipImage',
          `source=${source} id=${id} reason=${!name ? 'sem name' : 'sem image_url'}`,
        )
        return
      }
      seen.add(id)
      const proxied = getProxiedImageUrl(imageUrl) || imageUrl
      images.push({ name, image_url: proxied, id })
      debugLog(
        'AISearchResults:collectedImage',
        `source=${source} name="${name}" id=${id} proxiedUrl=${proxied?.substring(0, 80)}`,
      )
    }

    // products primeiro: é o que carrega ficha e imagem
    grounded.forEach((p: any) => push(p, 'products'))
    refObjects.forEach((p: any) => push(p, 'ref-object'))

    debugLog(
      'AISearchResults:totalCollectedImages',
      `count=${images.length} (products=${grounded.length}, refObjects=${refObjects.length})`,
    )
    debugGroupEnd()

    return images
  }, [result])

  const { processedContent, mentionedProductIds } = useMemo(() => {
    if (!result?.content) return { processedContent: '', mentionedProductIds: [] as string[] }
    const rawContent = result.content.replace(/realizando busca profunda my way/gi, '').trim()
    debugGroup('AISearchResults:processedContent')
    debugLog(
      'AISearchResults:rawContent',
      `len=${safeLen(rawContent)} productImages=${productImages.length}`,
    )
    const processed = processProductImages(rawContent, productImages)
    debugLog(
      'AISearchResults:processedContent',
      `inputLen=${safeLen(rawContent)} outputLen=${safeLen(processed.content)}`,
    )
    debugGroupEnd()
    return {
      processedContent: processed.content,
      mentionedProductIds: processed.mentionedProductIds,
    }
  }, [result?.content, productImages])

  const mentionedProducts = useMemo(() => {
    if (!mentionedProductIds.length) return []
    const idSet = new Set(mentionedProductIds)
    const allProducts = [
      ...(result?.products || []),
      ...(result?.referenced_internal_products || []),
    ]
    const seen = new Set<string>()
    return allProducts.filter((p: any) => {
      if (!p?.id || !idSet.has(p.id) || seen.has(p.id)) return false
      seen.add(p.id)
      return true
    })
  }, [mentionedProductIds, result?.products, result?.referenced_internal_products])

  if (isLoading && (!result || !result.is_intermediate)) {
    return (
      <div
        ref={containerRef}
        id="ai-search-results"
        className={cn('scroll-mt-32 relative w-full py-16', className)}
      >
        <div className="relative z-10 flex flex-col items-center justify-center space-y-6">
          <AILoader size="large" />
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div
        ref={containerRef}
        className={cn(
          'scroll-mt-32 rounded-xl border border-red-500/20 bg-red-500/10 p-6 text-red-500',
          className,
        )}
      >
        <div className="flex items-center space-x-2">
          <AlertCircle className="h-5 w-5" />
          <p>{error}</p>
        </div>
      </div>
    )
  }

  if (!result) return null

  const confidenceColor =
    result.confidence_level === 'high'
      ? 'text-green-400 bg-green-400/10 border-green-400/20 shadow-[0_0_10px_rgba(34,197,94,0.2)]'
      : result.confidence_level === 'medium'
        ? 'text-amber-400 bg-amber-400/10 border-amber-400/20 shadow-[0_0_10px_rgba(251,191,36,0.2)]'
        : 'text-red-400 bg-red-400/10 border-red-400/20 shadow-[0_0_10px_rgba(239,68,68,0.2)]'

  return (
    <div
      ref={containerRef}
      className={cn(
        'scroll-mt-32 rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl',
        className,
      )}
    >
      <div className="mb-6 flex flex-row items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="flex items-center space-x-3 min-w-0">
          <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10">
            <Sparkles className="h-5 w-5 text-primary drop-shadow-[0_0_8px_rgba(var(--primary),0.5)]" />
          </div>
          <h3 className="text-base sm:text-lg font-semibold text-slate-100 truncate">
            Consultor Técnico IA
          </h3>
        </div>

        {result.confidence_level && (
          <div
            className={cn(
              'inline-flex shrink-0 items-center space-x-1.5 rounded-full border px-3 py-1 text-xs font-medium uppercase tracking-wider',
              confidenceColor,
              !isAdmin && 'px-2',
            )}
            title={!isAdmin ? `Confiança: ${result.confidence_level}` : undefined}
          >
            {result.confidence_level === 'high' ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            {isAdmin && (
              <span className="hidden sm:inline">Confiança: {result.confidence_level}</span>
            )}
          </div>
        )}
      </div>

      <div
        className={cn(
          'text-slate-300 leading-relaxed',
          result.is_intermediate && 'flex justify-center py-8',
        )}
      >
        {result.is_intermediate ? (
          <AILoader size="default" />
        ) : (
          <MarkdownWithTables markdown={processedContent} />
        )}
      </div>

      {mentionedProducts.length > 0 && !result.is_intermediate && (
        <div className="mt-6">
          <div className="flex items-center gap-3 mb-4">
            <span className="w-8 h-[1px] bg-green-900/50" />
            <h4 className="text-xs font-bold tracking-widest text-zinc-500 uppercase">
              Produtos Mencionados
            </h4>
            <span className="flex-1 h-[1px] bg-green-900/30" />
          </div>
          <div className="not-prose overflow-hidden max-w-full">
            <ReferencedProducts products={mentionedProducts} />
          </div>
        </div>
      )}

      {result.should_show_whatsapp_button && !result.is_intermediate && (
        <div className="mt-6 rounded-lg border border-green-500/20 bg-green-500/10 p-4">
          <div className="flex flex-col items-center justify-between space-y-4 sm:flex-row sm:space-y-0">
            <div className="text-sm text-green-400">
              <span className="font-semibold block mb-1">Recomendação do Consultor:</span>
              {result.whatsapp_reason ||
                'Este projeto requer análise detalhada por um especialista.'}
            </div>
            <Button
              className="w-full bg-green-600 hover:bg-green-700 text-white sm:w-auto shrink-0"
              onClick={() => {
                openWhatsapp(
                  `Olá! Gostaria de falar com um especialista sobre o seguinte resultado da IA:\n\n${result.content?.substring(0, 150)}...`,
                )
              }}
            >
              Falar com Especialista
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
