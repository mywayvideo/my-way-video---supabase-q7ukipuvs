import {
  calculateTotalUSDFromValues,
  calculateBRLFromUSD,
  isDigitalDownload,
} from '@/utils/pricing-engine'

export interface PriceSettings {
  markup: number
  freight_per_kg_usd: number
  weight_margin: number
}

export interface ExchangeRateSettings {
  usd_to_brl: number
  spread_percentage: number
}

export function calculatePriceBRL(
  priceUsd: number | null | undefined,
  weight: number | null | undefined,
  discountPercentage: number | null | undefined,
  priceSettings: PriceSettings | null,
  exchangeRate: ExchangeRateSettings | null,
  product?: any,
): number | null {
  const digital = product ? isDigitalDownload(product) : false

  if (!priceUsd || priceUsd <= 0) return null
  if (!digital && (!weight || weight <= 0)) return null
  if (!priceSettings || !exchangeRate) return null

  let effectivePriceUsd = priceUsd
  if (discountPercentage && discountPercentage > 0) {
    effectivePriceUsd = priceUsd * (1 - discountPercentage / 100)
  }

  // digital: 20% do preco de venda no lugar do frete por peso (18/12/2026)
  const totalUSD = calculateTotalUSDFromValues(
    effectivePriceUsd,
    Number(weight) || 0,
    priceSettings,
    digital,
  )
  if (totalUSD <= 0) return null

  const brlValue = calculateBRLFromUSD(totalUSD, exchangeRate)
  return Math.round(brlValue * 100) / 100
}
