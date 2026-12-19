import { useCallback, useEffect, useState } from 'react'

export type PolicyLanguage = 'en' | 'pt'

const STORAGE_KEY = 'myway-policy-language'

function readInitialLanguage(): PolicyLanguage {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored === 'en' || stored === 'pt') return stored
  } catch {
    // localStorage indisponível — segue para detecção do navegador
  }
  try {
    return window.navigator.language?.toLowerCase().startsWith('pt') ? 'pt' : 'en'
  } catch {
    return 'en'
  }
}

/**
 * Idioma compartilhado pelas quatro páginas de política (Privacy, Terms,
 * Refund, Shipping). Persiste no navegador (localStorage) e, na primeira
 * visita, usa o idioma do navegador ("pt*" => português, caso contrário inglês).
 */
export function usePolicyLanguage() {
  const [language, setLanguage] = useState<PolicyLanguage>(() => readInitialLanguage())

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, language)
    } catch {
      // sem persistência disponível — a escolha vale apenas para a página atual
    }
  }, [language])

  const toggleLanguage = useCallback(() => {
    setLanguage((current) => (current === 'en' ? 'pt' : 'en'))
  }, [])

  return { language, setLanguage, toggleLanguage }
}
