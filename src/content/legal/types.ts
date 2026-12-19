import type { PolicyLanguage } from '@/hooks/use-policy-language'

export interface PolicySection {
  heading: string
  body: string
  /** Seção de contato: em vez de body, mostra os contatos vindos do banco. */
  contact?: boolean
}

export interface PolicyContent {
  title: string
  lastUpdatedLabel: string
  toggleLabels: { en: string; pt: string }
  sections: PolicySection[]
}

export type PolicyContentByLanguage = Record<PolicyLanguage, PolicyContent>
