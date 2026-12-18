import { calculateFinalPrice } from './pricing'

export const LBS_TO_KG_RATIO = 2.20462

/**
 * Frete de software digital, sobre o preco de venda.
 *
 * Regra do Patrick (18/12/2026): licenca entregue por download nao tem
 * despacho fisico, entao o termo "peso x frete por quilo" e substituido por
 * um custo fixo de 20% do preco de venda. Tem de espelhar
 * public.digital_shipping_rate() no banco, que e quem grava price_brl.
 */
export const DIGITAL_SHIPPING_RATE = 0.2

export interface PriceSettingsData {
  markup: number
  freight_per_kg_usd: number
  weight_margin: number
  exchange_rate: number
  exchange_spread: number
}

export interface ExchangeRateData {
  usd_to_brl: number
  spread_percentage: number
}

export function calculateWeightKG(weightLbs: number, weightMarginLbs: number = 0): number {
  return (weightLbs + weightMarginLbs) / LBS_TO_KG_RATIO
}

export function calculateShippingCostUSD(
  weightLbs: number,
  freightPerKgUsd: number,
  weightMarginLbs: number = 0,
): number {
  if (weightLbs <= 0 || freightPerKgUsd <= 0) return 0
  const weightKG = calculateWeightKG(weightLbs, weightMarginLbs)
  return weightKG * freightPerKgUsd
}

/** Software entregue por download (sem dongle, sem despacho fisico). */
export function isDigitalDownload(product: any): boolean {
  return product?.is_digital_download === true
}

export function calculateTotalUSD(
  product: any,
  settings: Pick<PriceSettingsData, 'markup' | 'freight_per_kg_usd' | 'weight_margin'>,
): number {
  const priceUSD = calculateFinalPrice(product)
  if (priceUSD <= 0) return 0

  if (settings.markup <= 0) return 0

  // digital: 20% do preco de venda no lugar do frete por peso; peso irrelevante
  if (isDigitalDownload(product)) {
    return (priceUSD * (1 + DIGITAL_SHIPPING_RATE)) / settings.markup
  }

  const weightLbs = Number(product?.weight) || 0
  if (weightLbs <= 0) return 0

  const shipping = calculateShippingCostUSD(
    weightLbs,
    settings.freight_per_kg_usd,
    settings.weight_margin,
  )

  return (priceUSD + shipping) / settings.markup
}

export function calculateTotalUSDFromValues(
  priceUSD: number,
  weightLbs: number,
  settings: Pick<PriceSettingsData, 'markup' | 'freight_per_kg_usd' | 'weight_margin'>,
  digital: boolean = false,
): number {
  if (priceUSD <= 0) return 0
  if (settings.markup <= 0) return 0

  if (digital) {
    return (priceUSD * (1 + DIGITAL_SHIPPING_RATE)) / settings.markup
  }

  if (weightLbs <= 0) return 0

  const shipping = calculateShippingCostUSD(
    weightLbs,
    settings.freight_per_kg_usd,
    settings.weight_margin,
  )

  return (priceUSD + shipping) / settings.markup
}

export function calculateBRLFromUSD(totalUSD: number, exchangeRate: ExchangeRateData): number {
  if (totalUSD <= 0) return 0
  return totalUSD * (exchangeRate.usd_to_brl * (1 + exchangeRate.spread_percentage / 100))
}

export function calculateTotalBRL(
  product: any,
  priceSettings: PriceSettingsData,
  exchangeRate: ExchangeRateData,
): number {
  const totalUSD = calculateTotalUSD(product, priceSettings)
  return calculateBRLFromUSD(totalUSD, exchangeRate)
}
