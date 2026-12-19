import type { PolicyContentByLanguage } from './types'

export const shippingPolicyContent: PolicyContentByLanguage = {
  en: {
    title: 'Shipping Policy',
    lastUpdatedLabel: 'Last Updated',
    toggleLabels: { en: 'English', pt: 'Portuguese' },
    sections: [
      {
        heading: '1. Destinations',
        body: 'My Way Video successfully ships high-end audiovisual equipment to most major domestic and international destinations. Actual availability of shipping methods may vary dynamically based on your exact global location and the specific weight/dimensions of the equipment ordered. For security reasons, we currently do not ship to standard P.O. Boxes or APO/FPO addresses for high-value technological items.',
      },
      {
        heading: '2. Processing Time (1-3 days)',
        body: 'All finalized orders are strictly subject to an internal processing, verification, and packing time of 1 to 3 business days before they are securely dispatched to the carrier. Order processing effectively occurs during normal regional business hours (Monday through Friday, excluding major recognized holidays).',
      },
      {
        heading: '3. Methods',
        body: 'We partner heavily with reliable, globally recognized logistics carriers such as FedEx, UPS, and DHL to ensure highly secure and timely delivery of your sensitive equipment. Available tiered shipping methods (such as Standard Ground, Expedited 2-Day, or Priority Overnight) will be dynamically presented at checkout based on your exact delivery postal code.',
      },
      {
        heading: '4. Delivery Estimates',
        body: 'Calculated delivery times are algorithmic estimates provided directly by the carrier routing networks and are categorically not guaranteed. Severe external factors such as unprecedented weather conditions, localized carrier service delays, global events, and complex customs inspections may unfortunately impact the final mile delivery date.',
      },
      {
        heading: '5. Customs/Duties',
        body: 'For cross-border and intercontinental shipments, the receiving customer is officially recognized as the importer of record and must fully comply with all laws, restrictions, and regulations of the destination country. Delivered orders may be strictly subject to unpredictable import taxes, heavy customs duties, and local brokerage fees, all of which are the sole financial responsibility of the customer.',
      },
      {
        heading: '6. Tracking',
        body: "Once your order has been successfully picked up and scanned by the carrier, you will promptly receive an automated confirmation email containing a live tracking link. You can continually use this specific tracking number to transparently monitor your package's physical journey through the carrier's proprietary website tracking portals.",
      },
      {
        heading: '7. Lost Shipments',
        body: 'If your official tracking information dictates that your package was delivered but you absolutely cannot locate it, or if the package appears to be permanently stuck in transit without updates, please contact us immediately so our logistics team can formally initiate an exhaustive trace and investigation with the carrier network.',
      },
      {
        heading: '8. Damage',
        body: 'If your package arrives visibly crushed, torn, or damaged, please meticulously note this explicitly with the carrier driver upon physical delivery signature, and urgently contact our dedicated support team within 48 hours. Crucially retain all exterior packaging materials and interior padding for immediate carrier photographic inspection purposes.',
      },
      {
        heading: '9. Contact',
        contact: true,
        body: 'For intricate shipping-related inquiries, freight quotes, or logistical assistance, securely reach out to our team at:',
      },
    ],
  },
  pt: {
    title: 'Política de Envio',
    lastUpdatedLabel: 'Última atualização',
    toggleLabels: { en: 'Inglês', pt: 'Português' },
    sections: [
      {
        heading: '1. Destinos',
        body: 'A My Way Video envia com sucesso equipamentos audiovisuais de alta qualidade para a maioria dos principais destinos nacionais e internacionais. A disponibilidade real dos métodos de envio pode variar dinamicamente conforme sua localização geográfica exata e o peso/dimensões específicos do equipamento pedido. Por motivos de segurança, atualmente não enviamos para caixas postais (P.O. Boxes) ou endereços APO/FPO em itens tecnológicos de alto valor.',
      },
      {
        heading: '2. Prazo de Processamento (1-3 dias)',
        body: 'Todos os pedidos finalizados estão estritamente sujeitos a um prazo interno de processamento, verificação e embalagem de 1 a 3 dias úteis antes de serem despachados com segurança para a transportadora. O processamento de pedidos ocorre efetivamente durante o horário comercial regional normal (segunda a sexta-feira, excluindo feriados reconhecidos).',
      },
      {
        heading: '3. Métodos',
        body: 'Trabalhamos fortemente com transportadoras logísticas confiáveis e globalmente reconhecidas, como FedEx, UPS e DHL, para garantir a entrega altamente segura e pontual do seu equipamento sensível. Os métodos de envio em níveis disponíveis (como Standard Ground, Expedited 2-Day ou Priority Overnight) serão apresentados dinamicamente no checkout com base no seu CEP exato de entrega.',
      },
      {
        heading: '4. Estimativas de Entrega',
        body: 'Os prazos de entrega calculados são estimativas algorítmicas fornecidas diretamente pelas redes de roteirização das transportadoras e categoricamente não são garantidos. Fatores externos severos, como condições climáticas sem precedentes, atrasos localizados no serviço das transportadoras, eventos globais e inspeções alfandegárias complexas podem, infelizmente, impactar a data de entrega do trecho final.',
      },
      {
        heading: '5. Alfândega/Impostos',
        body: 'Para remessas transfronteiriças e intercontinentais, o cliente destinatário é oficialmente reconhecido como importador de registro e deve cumprir integralmente todas as leis, restrições e regulamentos do país de destino. Pedidos entregues podem estar estritamente sujeitos a impostos de importação imprevisíveis, pesados tributos alfandegários e taxas locais de despacho, todos de responsabilidade financeira exclusiva do cliente.',
      },
      {
        heading: '6. Rastreamento',
        body: 'Assim que seu pedido for coletado e escaneado pela transportadora, você receberá prontamente um e-mail automático de confirmação contendo um link de rastreamento ativo. Você pode usar continuamente este número de rastreamento específico para monitorar de forma transparente a jornada física do seu pacote pelos portais de rastreamento do site da transportadora.',
      },
      {
        heading: '7. Remessas Perdidas',
        body: 'Se as informações oficiais de rastreamento indicarem que seu pacote foi entregue, mas você absolutamente não consegue localizá-lo, ou se o pacote parecer permanentemente preso em trânsito sem atualizações, entre em contato conosco imediatamente para que nossa equipe logística possa iniciar formalmente um rastreamento exaustivo e uma investigação junto à rede da transportadora.',
      },
      {
        heading: '8. Danos',
        body: 'Se o seu pacote chegar visivelmente amassado, rasgado ou danificado, registre meticulosamente isso explicitamente com o motorista da transportadora no momento da assinatura física da entrega e contate com urgência nossa equipe de suporte dedicada em até 48 horas. É crucial guardar todos os materiais de embalagem externos e o enchimento interno para fins de inspeção fotográfica imediata pela transportadora.',
      },
      {
        heading: '9. Contato',
        contact: true,
        body: 'Para consultas detalhadas relacionadas a envios, cotações de frete ou assistência logística, fale seguramente com nossa equipe:',
      },
    ],
  },
}
