import { useState, useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { productService } from '@/services/productService'
import { z } from 'zod'
import { useToast } from '@/hooks/use-toast'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase } from '@/lib/supabase/client'
import { calculateTotalUSDFromValues } from '@/utils/pricing-engine'
import { sanitizeSku } from '@/utils/sku-sanitizer'
import { normalizeSkuForBrand, isSonyBrand } from '@/utils/sku-normalize'
import { sanitizeSourceUrl } from '@/utils/source-url'
import { validateNcmExists } from '@/services/ncmService'
import { relatedProductsService } from '@/services/relatedProductsService'
import { categoryImportStagingService } from '@/services/categoryImportStagingService'

const productSchema = z.object({
  name: z.string().min(1, 'Nome é obrigatório'),
  sku: z.string().min(1, 'SKU é obrigatório'),
  manufacturer_id: z.string().catch('').default(''),
  price_cost: z.coerce.number().catch(0).default(0),
  price_usa: z.coerce.number().catch(0).default(0),
  price_brl: z.coerce.number().catch(0).default(0),
  price_nationalized_sales: z.preprocess(
    (val) => (val === '' ? null : val),
    z.coerce.number().nullable().optional(),
  ),
  price_nationalized_cost: z.preprocess(
    (val) => (val === '' ? null : val),
    z.coerce.number().nullable().optional(),
  ),
  price_nationalized_currency: z.string().catch('BRL').default('BRL'),
  stock: z.coerce.number().catch(0).default(0),
  category_id: z.string().min(1, 'Categoria é obrigatória'),
  category: z.string().catch('').default(''),
  description: z
    .any()
    .transform((v) => (typeof v === 'string' ? v : v ? JSON.stringify(v, null, 2) : '')),
  weight: z.coerce.number().catch(0).default(0),
  dimensions: z.string().catch('').default(''),
  image_url: z.string().catch('').default(''),
  ncm: z.string().catch('').default(''),
  is_special: z.boolean().catch(false).default(false),
  technical_info: z
    .any()
    .transform((v) => (typeof v === 'string' ? v : v ? JSON.stringify(v, null, 2) : '')),
  is_discontinued: z.boolean().catch(false).default(false),
  is_accessory: z.boolean().catch(false).default(false),
  is_digital_download: z.boolean().catch(false).default(false),
  manual_related_ids: z.array(z.string()).catch([]).default([]),
  ai_related_ids: z.array(z.string()).catch([]).default([]),
  price_usa_rebate: z.preprocess(
    (val) => (val === '' ? null : val),
    z.coerce.number().nullable().optional(),
  ),
  price_cost_rebate: z.preprocess(
    (val) => (val === '' ? null : val),
    z.coerce.number().nullable().optional(),
  ),
  date_rebate: z.string().nullable().optional(),
  website_url: z.string().catch('').default(''),
})

export interface UseProductFormProps {
  initialData?: any
  onSuccess?: () => void
}

export function useProductForm(props?: UseProductFormProps) {
  const { toast } = useToast()
  const navigate = useNavigate()
  const { id: routeId } = useParams<{ id: string }>()

  const initialId = props?.initialData?.id
  const id = initialId || routeId
  const isEditMode = !!id

  const [categories, setCategories] = useState<any[]>([])
  const [manufacturers, setManufacturers] = useState<any[]>([])
  const [isLoadingCategories, setIsLoadingCategories] = useState(true)
  const [isLoadingManufacturers, setIsLoadingManufacturers] = useState(true)
  const [isExtracting, setIsExtracting] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isLoadingProduct, setIsLoadingProduct] = useState(!!id)
  const [ncmSuggestions, setNcmSuggestions] = useState<any[]>([])
  const [isSuggestingNcm, setIsSuggestingNcm] = useState(false)
  const [productDates, setProductDates] = useState<{
    created_at?: string | null
    updated_at?: string | null
    last_reviewed_at?: string | null
  } | null>(null)
  const [isMarkingReviewed, setIsMarkingReviewed] = useState(false)

  const form = useForm<any>({
    resolver: zodResolver(productSchema),
    defaultValues: {
      name: '',
      sku: '',
      manufacturer_id: '',
      price_cost: 0,
      price_usa: 0,
      price_brl: 0,
      price_nationalized_sales: null,
      price_nationalized_cost: null,
      price_nationalized_currency: 'BRL',
      stock: 0,
      category_id: '',
      category: '',
      description: '',
      weight: 0,
      dimensions: '',
      image_url: '',
      ncm: '',
      is_special: false,
      technical_info: '',
      is_discontinued: false,
      is_accessory: false,
      is_digital_download: false,
      manual_related_ids: [],
      ai_related_ids: [],
      price_usa_rebate: null,
      price_cost_rebate: null,
      date_rebate: '',
      website_url: '',
    },
  })

  const loadCategories = async () => {
    try {
      const cats = await productService.getCategories()
      setCategories(cats)
    } catch {
      toast({ description: 'Erro ao carregar categorias', variant: 'destructive' })
    } finally {
      setIsLoadingCategories(false)
    }
  }

  const loadManufacturers = async () => {
    try {
      const mfgs = await productService.getManufacturers()
      setManufacturers(mfgs)
    } catch {
      toast({ description: 'Erro ao carregar fabricantes', variant: 'destructive' })
    } finally {
      setIsLoadingManufacturers(false)
    }
  }

  useEffect(() => {
    loadCategories()
    loadManufacturers()
  }, [toast])

  const initialDataStr = JSON.stringify(props?.initialData || {})

  useEffect(() => {
    if (props?.initialData && Object.keys(props.initialData).length > 0) {
      setProductDates({
        created_at: props.initialData.created_at || null,
        updated_at: props.initialData.updated_at || null,
        last_reviewed_at: props.initialData.last_reviewed_at || null,
      })
      form.reset({
        name: props.initialData.name || '',
        sku: props.initialData.sku || '',
        manufacturer_id: props.initialData.manufacturer_id || '',
        price_cost: props.initialData.price_cost || 0,
        price_usa: props.initialData.price_usd || props.initialData.price_usa || 0,
        price_brl: props.initialData.price_brl || 0,
        price_nationalized_sales: props.initialData.price_nationalized_sales ?? null,
        price_nationalized_cost: props.initialData.price_nationalized_cost ?? null,
        price_nationalized_currency: props.initialData.price_nationalized_currency || 'BRL',
        stock: props.initialData.stock || 0,
        category_id: props.initialData.category_id || '',
        category: props.initialData.category || '',
        description: props.initialData.description || '',
        weight: props.initialData.weight || 0,
        dimensions: props.initialData.dimensions || '',
        image_url: props.initialData.image_url || '',
        ncm: props.initialData.ncm || '',
        is_special: props.initialData.is_special || false,
        technical_info: props.initialData.technical_info || '',
        is_discontinued: props.initialData.is_discontinued || false,
        is_accessory: props.initialData.is_accessory || false,
        is_digital_download: (props.initialData as any).is_digital_download || false,
        manual_related_ids: props.initialData.manual_related_ids || [],
        ai_related_ids: props.initialData.ai_related_ids || [],
        price_usa_rebate: props.initialData.price_usa_rebate ?? null,
        price_cost_rebate: props.initialData.price_cost_rebate ?? null,
        date_rebate: props.initialData.date_rebate || '',
        website_url: props.initialData.website_url || '',
      })
      setIsLoadingProduct(false)
    } else if (routeId) {
      const loadProduct = async () => {
        setIsLoadingProduct(true)
        try {
          const { data, error } = await supabase
            .from('products')
            .select('*')
            .eq('id', routeId)
            .single()
          if (error) throw error
          if (data) {
            setProductDates({
              created_at: (data as any).created_at || null,
              updated_at: (data as any).updated_at || null,
              last_reviewed_at: (data as any).last_reviewed_at || null,
            })
            form.reset({
              name: data.name || '',
              sku: data.sku || '',
              manufacturer_id: data.manufacturer_id || '',
              price_cost: data.price_cost || 0,
              price_usa: data.price_usd || 0,
              price_brl: data.price_brl || 0,
              price_nationalized_sales: data.price_nationalized_sales ?? null,
              price_nationalized_cost: data.price_nationalized_cost ?? null,
              price_nationalized_currency: data.price_nationalized_currency || 'BRL',
              stock: data.stock || 0,
              category_id: data.category_id || '',
              category: data.category || '',
              description: data.description || '',
              weight: data.weight || 0,
              dimensions: data.dimensions || '',
              image_url: data.image_url || '',
              ncm: data.ncm || '',
              is_special: data.is_special || false,
              technical_info: data.technical_info || '',
              is_discontinued: data.is_discontinued || false,
              is_accessory: (data as any).is_accessory || false,
              is_digital_download: (data as any).is_digital_download || false,
              manual_related_ids: data.manual_related_ids || [],
              ai_related_ids: data.ai_related_ids || [],
              price_usa_rebate: data.price_usa_rebate ?? null,
              price_cost_rebate: data.price_cost_rebate ?? null,
              date_rebate: data.date_rebate || '',
              website_url: (data as any).website_url || '',
            })
          }
        } catch (e) {
          toast({ description: 'Erro ao carregar produto', variant: 'destructive' })
          navigate('/admin/catalog')
        } finally {
          setIsLoadingProduct(false)
        }
      }
      loadProduct()
    } else {
      setIsLoadingProduct(false)
    }
  }, [routeId, initialDataStr, form, navigate, toast])

  const price_usa = form.watch('price_usa')
  const weight = form.watch('weight')
  const price_usa_rebate = form.watch('price_usa_rebate')
  const date_rebate = form.watch('date_rebate')
  const watch_is_digital = form.watch('is_digital_download')

  useEffect(() => {
    const updateBrl = async () => {
      const basePrice = Number(price_usa) || 0
      const rebatePrice = Number(price_usa_rebate) || 0

      let effectivePrice = basePrice
      if (rebatePrice > 0) {
        if (!date_rebate) {
          effectivePrice = rebatePrice
        } else {
          const rebateDate = new Date(date_rebate)
          if (rebateDate >= new Date()) {
            effectivePrice = rebatePrice
          }
        }
      }

      const w = Number(weight) || 0
      const digital = !!watch_is_digital

      if (effectivePrice > 0 && (w > 0 || digital)) {
        try {
          const { data: settings } = await supabase
            .from('price_settings')
            .select('markup, freight_per_kg_usd, weight_margin')
            .limit(1)
            .maybeSingle()

          if (settings) {
            const totalUSD = calculateTotalUSDFromValues(
              effectivePrice,
              w,
              {
                markup: Number(settings.markup) || 0,
                freight_per_kg_usd: Number(settings.freight_per_kg_usd) || 0,
                weight_margin: Number(settings.weight_margin) || 0,
              },
              digital,
            )
            if (totalUSD > 0) {
              form.setValue('price_brl', totalUSD, { shouldDirty: true })
            }
          }
        } catch {
          // Gracefully handle missing settings without hardcoded fallbacks
        }
      }
    }
    const debounce = setTimeout(updateBrl, 800)
    return () => clearTimeout(debounce)
  }, [price_usa, price_usa_rebate, date_rebate, weight, watch_is_digital, form])

  const handleExtractUrl = async (rawUrl: string) => {
    if (!rawUrl || !rawUrl.startsWith('http'))
      return toast({ description: 'URL inválida', variant: 'destructive' })
    // TRAVA (26/11/2026): URL de aba da B&H (/add-on-savings, /specs, /qa...) faz
    // o site servir OUTRO bloco da pagina — foi assim que US$ 181.038 entrou numa
    // camera de US$ 1.298. O extrator recebe sempre a URL canonica do produto.
    const { url, changed, removed } = sanitizeSourceUrl(rawUrl)
    if (!url.startsWith('http'))
      return toast({ description: 'URL inválida', variant: 'destructive' })
    if (changed) {
      toast({
        description: `A URL terminava em "${removed}" — uma aba da página, não o produto. Usei a URL do produto: ${url}`,
      })
      form.setValue('website_url', url, { shouldDirty: true })
    }
    setIsExtracting(true)
    try {
      // Leitura manual (botão Extrair): pede raspagem nova, não o snapshot do dia.
      const data = await productService.extractFromUrl(url, { refresh: true })
      if (data.error) {
        throw new Error(data.error)
      }
      const extractedSourceUrl = data.source_url || url

      // Regra de website_url:
      // Ao CRIAR um produto novo: salvar automaticamente em website_url
      // Ao EDITAR um produto existente com nova URL: NÃO sobrescrever silenciosamente.
      // Se já tem website_url diferente da nova extração, pedir confirmação ao usuário.
      if (!isEditMode) {
        form.setValue('website_url', extractedSourceUrl, { shouldDirty: true })
      } else {
        const currentWebsiteUrl = (form.getValues('website_url') || '').trim()
        if (!currentWebsiteUrl) {
          form.setValue('website_url', extractedSourceUrl, { shouldDirty: true })
        } else if (currentWebsiteUrl !== extractedSourceUrl) {
          const confirmOverwrite = window.confirm(
            `O produto já possui uma URL de origem associada:\n\nAtual: ${currentWebsiteUrl}\n\nNova: ${extractedSourceUrl}\n\nDeseja substituir a URL de origem existente pela nova URL?`,
          )
          if (confirmOverwrite) {
            form.setValue('website_url', extractedSourceUrl, { shouldDirty: true })
            toast({
              title: 'URL de origem atualizada',
              description: 'A URL do produto foi atualizada com o link da nova extração.',
            })
          } else {
            toast({
              title: 'URL preservada',
              description: 'A URL original foi mantida sem alterações.',
            })
          }
        }
      }

      if (data.name) form.setValue('name', data.name, { shouldDirty: true })
      if (data.sku) {
        const isSony =
          isSonyBrand(data.extracted_brand) ||
          isSonyBrand(data.manufacturer) ||
          (data.manufacturer_id &&
            categories &&
            manufacturers.some((m) => m.id === data.manufacturer_id && isSonyBrand(m.name)))
        const normalizedSku = isSony
          ? normalizeSkuForBrand(data.sku, 'Sony')
          : sanitizeSku(data.sku)
        form.setValue('sku', normalizedSku, { shouldDirty: true })
      }
      if (data.description) {
        const descStr =
          typeof data.description === 'string'
            ? data.description
            : JSON.stringify(data.description, null, 2)
        form.setValue('description', descStr, { shouldDirty: true })
      }
      if (data.technical_info) {
        const techInfoStr =
          typeof data.technical_info === 'string'
            ? data.technical_info
            : JSON.stringify(data.technical_info, null, 2)
        form.setValue('technical_info', techInfoStr, { shouldDirty: true })
      }
      if (data.image_url) form.setValue('image_url', data.image_url, { shouldDirty: true })
      if (data.dimensions) form.setValue('dimensions', data.dimensions, { shouldDirty: true })
      if (data.category) form.setValue('category', data.category, { shouldDirty: true })

      // REGRA 2: Quando categoria vier da extração, sugerir e EXIGIR confirmação antes de salvar
      if (data.category || data.category_id) {
        const rawCategory = (data.category || '').trim()
        const matchRes = categoryImportStagingService.resolveCategoryMatch({
          rawCategory,
          productName: data.name,
          productDescription: typeof data.description === 'string' ? data.description : '',
          productNcm: data.ncm,
          categories,
          mappings: [],
        })

        if (matchRes.isMatchedDirect && matchRes.matchedCategoryId) {
          form.setValue('category_id', matchRes.matchedCategoryId, { shouldDirty: true })
        } else if (matchRes.suggestedCategoryId) {
          // Não aplicar direto em silêncio: avisar e sugerir confirmação
          const acceptSuggestion = window.confirm(
            `Categoria detectada: "${rawCategory || 'Desconhecida'}".\n\nSugestão de similaridade: "${matchRes.suggestedCategoryName}".\n\nDeseja confirmar e aplicar esta categoria ao produto?`,
          )
          if (acceptSuggestion) {
            form.setValue('category_id', matchRes.suggestedCategoryId, { shouldDirty: true })
            toast({
              title: 'Categoria confirmada',
              description: `Categoria "${matchRes.suggestedCategoryName}" aplicada ao formulário.`,
            })
          } else {
            form.setValue('category_id', '', { shouldDirty: true })
            toast({
              title: 'Categoria pendente',
              description: 'Selecione manualmente a categoria do produto antes de salvar.',
              variant: 'default',
            })
          }
        } else {
          form.setValue('category_id', '', { shouldDirty: true })
          toast({
            title: 'Categoria não identificada',
            description: `A categoria "${rawCategory}" não foi encontrada no catálogo. Selecione uma categoria válida.`,
            variant: 'destructive',
          })
        }
      }
      if (data.manufacturer_id) {
        form.setValue('manufacturer_id', data.manufacturer_id, { shouldDirty: true })
      }
      if (data.price_usa)
        form.setValue('price_usa', parseFloat(data.price_usa) || 0, { shouldDirty: true })
      if (data.price_cost)
        form.setValue('price_cost', parseFloat(data.price_cost) || 0, { shouldDirty: true })
      if (data.weight) form.setValue('weight', parseFloat(data.weight) || 0, { shouldDirty: true })
      if (data.stock) form.setValue('stock', parseInt(data.stock, 10) || 0, { shouldDirty: true })
      form.setValue('is_discontinued', data.is_discontinued === 'true', { shouldDirty: true })
      form.setValue('is_special', data.is_special === 'true', { shouldDirty: true })

      // A edge devolve o ESTADO da ficha, não só "ok": ficha curta não é sucesso pleno.
      // Antes, "sucesso" com 5 linhas deixava passar ficha que não serve para compatibilidade.
      if ((data as any).extraction_status === 'thin') {
        toast({
          title: 'Ficha técnica curta',
          description: `A B&H devolveu só ${(data as any).pair_count} especificações desta página. Os campos foram preenchidos — confira a ficha antes de salvar.`,
          variant: 'destructive',
        })
      } else {
        toast({
          description: `Dados extraídos com sucesso! (${(data as any).pair_count ?? '?'} especificações)${
            (data as any).from_cache ? ' — ficha do cache do dia' : ''
          }`,
        })
      }
    } catch (err: any) {
      toast({
        description: err.message || 'Não foi possível extrair dados da URL fornecida.',
        variant: 'destructive',
      })
    } finally {
      setIsExtracting(false)
    }
  }

  const handleSuggestNcm = async () => {
    const desc = form.getValues('description')
    if (!desc || desc.length < 10)
      return toast({ description: 'Insira uma descrição válida primeiro', variant: 'destructive' })
    setIsSuggestingNcm(true)
    try {
      const suggestions = await productService.suggestNcm(desc)
      setNcmSuggestions(suggestions)
    } catch (e) {
      toast({ description: 'Não foi possível sugerir NCM', variant: 'destructive' })
    } finally {
      setIsSuggestingNcm(false)
    }
  }

  const handleAddCategory = async (name: string) => {
    const trimmed = name.trim()
    if (!trimmed) {
      toast({ description: 'Nome da categoria é obrigatório', variant: 'destructive' })
      return false
    }

    const norm = trimmed.toLowerCase()
    const duplicate = categories.find((c: any) => (c.name || '').trim().toLowerCase() === norm)
    if (duplicate) {
      toast({
        title: 'Categoria duplicada',
        description: `Já existe uma categoria cadastrada como "${duplicate.name}".`,
        variant: 'destructive',
      })
      form.setValue('category_id', duplicate.id)
      return false
    }

    try {
      const { data, error } = await supabase
        .from('categories')
        .insert({ name: trimmed })
        .select()
        .single()
      if (error) throw error
      await loadCategories()
      form.setValue('category_id', data.id)
      toast({ description: 'Categoria adicionada com sucesso!' })
      return true
    } catch (e: any) {
      const msg = e?.message?.includes('uq_categories_normalized_name')
        ? 'Já existe uma categoria com este nome.'
        : 'Erro ao adicionar categoria'
      toast({ description: msg, variant: 'destructive' })
      return false
    }
  }

  const handleAddManufacturer = async (name: string) => {
    try {
      const { data, error } = await supabase
        .from('manufacturers')
        .insert({ name })
        .select()
        .single()
      if (error) throw error
      await loadManufacturers()
      form.setValue('manufacturer_id', data.id)
      toast({ description: 'Fabricante adicionado com sucesso!' })
      return true
    } catch (e) {
      toast({ description: 'Erro ao adicionar fabricante', variant: 'destructive' })
      return false
    }
  }

  const handleMarkAsReviewed = async () => {
    if (!id) return
    setIsMarkingReviewed(true)
    try {
      const updated = await productService.markProductAsReviewed(id)
      if (updated) {
        setProductDates((prev) => ({
          ...prev,
          last_reviewed_at: (updated as any).last_reviewed_at,
          updated_at: (updated as any).updated_at ?? prev?.updated_at,
        }))
        toast({
          title: 'Produto revisado',
          description: 'Data de conferência atualizada com sucesso!',
        })
      }
    } catch (err: any) {
      toast({
        title: 'Erro ao marcar como revisado',
        description: err?.message || 'Falha ao atualizar data de revisão.',
        variant: 'destructive',
      })
    } finally {
      setIsMarkingReviewed(false)
    }
  }

  // Mostra no cadastro o que a rotina de compatibilidade produziu.
  // Antes o pipeline rodava em silêncio: o vínculo existia no banco e ninguém
  // sabia, porque a tela só o exibia ao reabrir o produto.
  const reportarCompatibilidade = (result: any) => {
    if (!result || result.skipped) return
    if (result.compat_error) {
      toast({
        title: 'Compatibilidade não foi gerada',
        description: result.compat_error,
        variant: 'destructive',
      })
      return
    }
    const aplicado = result.compat_applied
    if (!aplicado) return
    const inseridas = Number(aplicado.inseridas ?? 0)
    const sugeridas = Number(aplicado.sugeridas ?? 0)
    if (sugeridas === 0) return
    if (inseridas > 0) {
      toast({
        title: `${inseridas} ${inseridas === 1 ? 'sugestão criada' : 'sugestões criadas'}`,
        description:
          'Compatibilidade gravada como "sugerido". Aprove em Compatibilidade › Revisar sugestões para aparecer no site.',
      })
    } else {
      toast({
        title: 'Nenhum vínculo novo de compatibilidade',
        description: `${sugeridas} ${sugeridas === 1 ? 'par já existia' : 'pares já existiam'} (aprovado ou sugerido).`,
      })
    }
  }

  const onSubmit = async (data: any) => {
    // REGRA 1: Recusar salvamento individual com categoria vazia/inválida
    const rawCatId = (data.category_id || '').trim()
    const validCategory = categories.find((c) => c.id === rawCatId)
    if (!rawCatId || !validCategory) {
      form.setError('category_id', {
        type: 'manual',
        message: 'Categoria obrigatória: selecione uma categoria válida do catálogo.',
      })
      toast({
        title: 'Categoria obrigatória',
        description: 'O salvamento de produto exige uma categoria válida do catálogo.',
        variant: 'destructive',
      })
      return
    }

    // TRAVA (26/11/2026): rebate sem data vira desconto PERMANENTE.
    // `getEffectiveUsdPrice` faz `if (!date_rebate) return rebate` — sem data o
    // preço de rebate nunca expira. Existem 41 produtos nesse estado no catálogo.
    // Aqui o cadastro recusa: rebate exige data de término.
    const rebateValue = Number(data.price_usa_rebate)
    if (Number.isFinite(rebateValue) && rebateValue > 0 && !data.date_rebate) {
      form.setError('date_rebate', {
        type: 'manual',
        message: 'Rebate exige data de término — sem data ele vira desconto permanente.',
      })
      toast({
        title: 'Rebate sem data',
        description:
          'Informe a data de término do rebate. Sem data, o preço de rebate nunca expira e vira desconto permanente.',
        variant: 'destructive',
      })
      return
    }

    setIsSaving(true)
    try {
      // Validação estrita do NCM no submit: só grava se corresponder a código em
      // imp_sim_tax_rates (ou for 0000.00.00). validateNcmExists usa cache em memória,
      // então código já validado no campo autocomplete não gera nova query.
      if (data.ncm && data.ncm.trim() !== '') {
        const isNcmValid = await validateNcmExists(data.ncm)
        if (!isNcmValid) {
          form.setError('ncm', {
            type: 'manual',
            message: 'Selecione um NCM da lista — o código digitado não existe na base.',
          })
          toast({
            title: 'NCM Inválido',
            description: 'Selecione um NCM da lista — o código digitado não existe na base.',
            variant: 'destructive',
          })
          setIsSaving(false)
          return
        }
      }

      const selectedMfg = manufacturers.find((m) => m.id === data.manufacturer_id)
      const mfgName = selectedMfg?.name || ''
      const isSony = isSonyBrand(mfgName)

      // Normaliza SKU antes de salvar (remover traço, uppercase, trim se Sony)
      const normalizedSku = normalizeSkuForBrand(data.sku, mfgName)

      const payload = {
        ...data,
        sku: normalizedSku,
        category_id: data.category_id && data.category_id.trim() !== '' ? data.category_id : null,
        manufacturer_id:
          data.manufacturer_id && data.manufacturer_id.trim() !== '' ? data.manufacturer_id : null,
        price_usa_rebate: data.price_usa_rebate === '' ? null : (data.price_usa_rebate ?? null),
        price_cost_rebate: data.price_cost_rebate === '' ? null : (data.price_cost_rebate ?? null),
        date_rebate: data.date_rebate === '' ? null : (data.date_rebate ?? null),
        website_url: data.website_url ? sanitizeSourceUrl(String(data.website_url)).url : null,
      }

      // Se SKU mudou ou foi normalizado no formulário, reflete o valor no form
      if (normalizedSku !== data.sku) {
        form.setValue('sku', normalizedSku)
      }

      // Checagem de duplicidade comparando pela chave normalizada (em criação ou edição)
      const duplicateProduct = await productService.findDuplicateProductByNormalizedSku(
        payload.sku,
        {
          manufacturerId: payload.manufacturer_id,
          manufacturerName: mfgName,
          excludeProductId: isEditMode ? id : null,
        },
      )

      if (duplicateProduct) {
        form.setError('sku', {
          type: 'manual',
          message: `Este SKU já existe (colide com "${duplicateProduct.sku}")`,
        })
        setIsSaving(false)
        return
      }

      if (!isEditMode) {
        const created = await productService.createProduct(payload)
        toast({ description: 'Produto e Rebates salvos com sucesso!' })
        if (created?.id) {
          // Disparar geração de relacionados em segundo plano para produto novo
          relatedProductsService.triggerBackgroundGeneration(created.id, {
            onResult: reportarCompatibilidade,
          })
        }
      } else {
        // Checar se houve alteração em nome, descrição ou categoria para disparar pipeline
        const initial = props?.initialData || {}
        const nameChanged = payload.name !== initial.name
        const descChanged = payload.description !== initial.description
        const catChanged =
          payload.category !== initial.category || payload.category_id !== initial.category_id

        await productService.updateProduct(id!, payload)
        toast({ description: 'Produto e Rebates salvos com sucesso!' })

        // C2: toda edição dispara os dois pipelines (similares + compatibilidade).
        // Antes só disparava com nome/descrição/categoria alterados, então corrigir
        // uma spec ou trocar o fabricante não gerava vínculo nenhum.
        if (id) {
          relatedProductsService.triggerBackgroundGeneration(id, {
            onResult: reportarCompatibilidade,
          })
        }
        void nameChanged
        void descChanged
        void catChanged
      }

      if (props?.onSuccess) {
        props.onSuccess()
      } else {
        setTimeout(() => navigate('/admin/catalog'), 2000)
      }
    } catch (err) {
      toast({ description: 'Erro ao salvar dados. Verifique a conexão.', variant: 'destructive' })
    } finally {
      setIsSaving(false)
    }
  }

  return {
    form,
    categories,
    manufacturers,
    isLoadingCategories,
    isLoadingManufacturers,
    isLoadingProduct,
    isExtracting,
    isSaving,
    handleExtractUrl,
    handleSuggestNcm,
    ncmSuggestions,
    setNcmSuggestions,
    isSuggestingNcm,
    onSubmit,
    isEditMode,
    handleAddCategory,
    handleAddManufacturer,
    productDates,
    setProductDates,
    handleMarkAsReviewed,
    isMarkingReviewed,
    checkSkuExists: async (sku: string) => {
      if (!sku) return false
      try {
        const mfgId = form.getValues('manufacturer_id')
        const mfg = manufacturers.find((m) => m.id === mfgId)
        const duplicate = await productService.findDuplicateProductByNormalizedSku(sku, {
          manufacturerId: mfgId || null,
          manufacturerName: mfg?.name || null,
          excludeProductId: isEditMode ? id : null,
        })
        return !!duplicate
      } catch (error) {
        console.error('Erro ao verificar SKU:', error)
        return false
      }
    },
  }
}
