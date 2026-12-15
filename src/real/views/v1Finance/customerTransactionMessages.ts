/**
 * Four-language copy for the customer-facing finance / fulfilment / after-sales
 * panels (P23, P27, P28 public views).
 *
 * The customer dictionary in `src/i18n/customerMessages.ts` is owned by ui-ux.
 * This local domain dictionary follows the same rule — English source text is
 * the fallback, never a raw key — and first consults the shared dictionary so
 * existing keys are reused. The key list is exported via
 * `listCustomerTransactionKeys()` for ui-ux to merge; once merged, entries here
 * can be removed without changing the panels.
 *
 * Nothing in this file may mention internal approval, bank references,
 * vouchers, warehouses, risk freezes or liability findings.
 */
import {
  customerText,
  hasCustomerMessage,
  type CustomerLocale,
} from '../../../i18n/customerMessages';

type Entry = Partial<Record<CustomerLocale, string>>;

export const TRANSACTION_MESSAGES: Record<string, Entry> = {
  // ---- Shared ----
  'Payment & refunds': { 'zh-CN': '付款与退款', es: 'Pagos y reembolsos', fr: 'Paiements et remboursements' },
  'Fulfilment & delivery': { 'zh-CN': '履约与物流', es: 'Preparación y entrega', fr: 'Préparation et livraison' },
  'After-sales service': { 'zh-CN': '售后服务', es: 'Servicio posventa', fr: 'Service après-vente' },
  'Order documents': { 'zh-CN': '订单单据', es: 'Documentos del pedido', fr: 'Documents de la commande' },
  'Order progress': { 'zh-CN': '订单进度', es: 'Progreso del pedido', fr: 'Progression de la commande' },
  Refresh: { 'zh-CN': '刷新', es: 'Actualizar', fr: 'Actualiser' },
  Retry: { 'zh-CN': '重试', es: 'Reintentar', fr: 'Réessayer' },
  Download: { 'zh-CN': '下载', es: 'Descargar', fr: 'Télécharger' },
  Close: { 'zh-CN': '关闭', es: 'Cerrar', fr: 'Fermer' },
  Cancel: { 'zh-CN': '取消', es: 'Cancelar', fr: 'Annuler' },
  'Loading…': { 'zh-CN': '加载中…', es: 'Cargando…', fr: 'Chargement…' },

  // ---- Payment & refunds ----
  'Amount due': { 'zh-CN': '应付金额', es: 'Importe a pagar', fr: 'Montant dû' },
  Paid: { 'zh-CN': '已付', es: 'Pagado', fr: 'Payé' },
  'Paid to date': { 'zh-CN': '已付金额', es: 'Pagado hasta la fecha', fr: 'Payé à ce jour' },
  Refunded: { 'zh-CN': '已退款', es: 'Reembolsado', fr: 'Remboursé' },
  Outstanding: { 'zh-CN': '未结清', es: 'Pendiente', fr: 'Solde dû' },
  'Overpayment recorded': { 'zh-CN': '已记录超付', es: 'Sobrepago registrado', fr: 'Trop-perçu enregistré' },
  'Payment records': { 'zh-CN': '付款记录', es: 'Registros de pago', fr: 'Historique des paiements' },
  'Refund records': { 'zh-CN': '退款记录', es: 'Registros de reembolso', fr: 'Historique des remboursements' },
  'No payment records yet.': {
    'zh-CN': '暂无付款记录。',
    es: 'Aún no hay registros de pago.',
    fr: 'Aucun paiement enregistré pour le moment.',
  },
  'No refund records yet.': {
    'zh-CN': '暂无退款记录。',
    es: 'Aún no hay registros de reembolso.',
    fr: 'Aucun remboursement enregistré pour le moment.',
  },
  'Payment records appear here after our finance team confirms the receipt of funds.': {
    'zh-CN': '财务确认到账后，付款记录会显示在这里。',
    es: 'Los registros de pago aparecen aquí una vez que nuestro equipo financiero confirma la recepción de los fondos.',
    fr: 'Les paiements apparaissent ici dès que notre équipe financière confirme la réception des fonds.',
  },
  'Amounts are shown in USD. This view only shows payments and refunds for this order.': {
    'zh-CN': '金额以美元显示。此视图仅显示本订单的付款与退款记录。',
    es: 'Los importes se muestran en USD. Esta vista solo muestra pagos y reembolsos de este pedido.',
    fr: 'Les montants sont affichés en USD. Cette vue présente uniquement les paiements et remboursements de cette commande.',
  },
  'Payment status: awaiting payment': { 'zh-CN': '付款状态：待付款', es: 'Estado de pago: pendiente de pago', fr: 'Statut de paiement : en attente de paiement' },
  'Payment status: partially paid': { 'zh-CN': '付款状态：部分付款', es: 'Estado de pago: pago parcial', fr: 'Statut de paiement : partiellement payé' },
  'Payment status: paid': { 'zh-CN': '付款状态：已付款', es: 'Estado de pago: pagado', fr: 'Statut de paiement : payé' },
  'Payment status: paid in full': { 'zh-CN': '付款状态：已结清', es: 'Estado de pago: pagado en su totalidad', fr: 'Statut de paiement : intégralement payé' },
  'Payment status: overpayment recorded': { 'zh-CN': '付款状态：已记录超付', es: 'Estado de pago: sobrepago registrado', fr: 'Statut de paiement : trop-perçu enregistré' },
  'Payment status: refunded': { 'zh-CN': '付款状态：已退款', es: 'Estado de pago: reembolsado', fr: 'Statut de paiement : remboursé' },
  'Payment status: processing': { 'zh-CN': '付款状态：处理中', es: 'Estado de pago: en proceso', fr: 'Statut de paiement : en cours de traitement' },
  'Payment status: updated': { 'zh-CN': '付款状态：已更新', es: 'Estado de pago: actualizado', fr: 'Statut de paiement : mis à jour' },
  'Payment received': { 'zh-CN': '已到账', es: 'Pago recibido', fr: 'Paiement reçu' },
  'Payment adjusted': { 'zh-CN': '付款已调整', es: 'Pago ajustado', fr: 'Paiement ajusté' },
  'Applied to this order': { 'zh-CN': '计入本订单', es: 'Aplicado a este pedido', fr: 'Imputé à cette commande' },
  'Recorded as overpayment': { 'zh-CN': '记录为超付', es: 'Registrado como sobrepago', fr: 'Enregistré comme trop-perçu' },
  'Goods refund': { 'zh-CN': '商品退款', es: 'Reembolso de mercancía', fr: 'Remboursement de marchandises' },
  'Overpayment refund': { 'zh-CN': '超付退款', es: 'Reembolso de sobrepago', fr: 'Remboursement du trop-perçu' },
  'Refund completed': { 'zh-CN': '退款已完成', es: 'Reembolso completado', fr: 'Remboursement effectué' },
  'Payment details could not be loaded.': {
    'zh-CN': '付款详情加载失败。',
    es: 'No se pudieron cargar los detalles de pago.',
    fr: 'Impossible de charger les détails du paiement.',
  },

  // ---- Fulfilment / delivery ----
  'Delivery progress': { 'zh-CN': '物流进度', es: 'Progreso de la entrega', fr: 'Suivi de la livraison' },
  'No delivery updates yet.': {
    'zh-CN': '暂无物流进度。',
    es: 'Aún no hay novedades de entrega.',
    fr: 'Aucune mise à jour de livraison pour le moment.',
  },
  'Tracking information': { 'zh-CN': '物流信息', es: 'Información de seguimiento', fr: 'Informations de suivi' },
  'No tracking information has been registered yet.': {
    'zh-CN': '尚未登记物流信息。',
    es: 'Aún no se ha registrado información de seguimiento.',
    fr: 'Aucune information de suivi n’a encore été enregistrée.',
  },
  'Transport mode': { 'zh-CN': '运输方式', es: 'Modo de transporte', fr: 'Mode de transport' },
  Carrier: { 'zh-CN': '承运商', es: 'Transportista', fr: 'Transporteur' },
  Forwarder: { 'zh-CN': '货代', es: 'Agente de carga', fr: 'Transitaire' },
  'Tracking number': { 'zh-CN': '运单号', es: 'Número de seguimiento', fr: 'Numéro de suivi' },
  'Estimated arrival': { 'zh-CN': '预计送达', es: 'Llegada estimada', fr: 'Arrivée estimée' },
  'Delivery status': { 'zh-CN': '物流状态', es: 'Estado de la entrega', fr: 'Statut de la livraison' },
  'Track shipment': { 'zh-CN': '查看物流', es: 'Seguir el envío', fr: 'Suivre l’expédition' },
  'Logistics status: pending': { 'zh-CN': '物流状态：待发运', es: 'Estado logístico: pendiente', fr: 'Statut logistique : en attente' },
  'Logistics status: in transit': { 'zh-CN': '物流状态：运输中', es: 'Estado logístico: en tránsito', fr: 'Statut logistique : en transit' },
  'Logistics status: delivered': { 'zh-CN': '物流状态：已送达', es: 'Estado logístico: entregado', fr: 'Statut logistique : livré' },
  'Logistics status: exception': { 'zh-CN': '物流状态：异常', es: 'Estado logístico: incidencia', fr: 'Statut logistique : incident' },
  'Logistics status: updated': { 'zh-CN': '物流状态：已更新', es: 'Estado logístico: actualizado', fr: 'Statut logistique : mis à jour' },
  'Transport: express': { 'zh-CN': '运输方式：快递', es: 'Transporte: exprés', fr: 'Transport : express' },
  'Transport: air': { 'zh-CN': '运输方式：空运', es: 'Transporte: aéreo', fr: 'Transport : aérien' },
  'Transport: sea': { 'zh-CN': '运输方式：海运', es: 'Transporte: marítimo', fr: 'Transport : maritime' },
  'Transport: customer pickup': { 'zh-CN': '运输方式：客户自提', es: 'Transporte: recogida por el cliente', fr: 'Transport : retrait par le client' },
  'Transport: other': { 'zh-CN': '运输方式：其他', es: 'Transporte: otro', fr: 'Transport : autre' },
  'Confirm receipt': { 'zh-CN': '确认收货', es: 'Confirmar recepción', fr: 'Confirmer la réception' },
  'Confirm you have received the goods?': { 'zh-CN': '确认已收到货物？', es: '¿Confirma que ha recibido la mercancía?', fr: 'Confirmez-vous avoir reçu les marchandises ?' },
  'This confirms that your company has received the full order. It cannot be undone.': {
    'zh-CN': '此操作确认贵司已收到整单货物，确认后不可撤回。',
    es: 'Esto confirma que su empresa ha recibido el pedido completo. No se puede deshacer.',
    fr: 'Cela confirme que votre entreprise a reçu la commande complète. Cette action est irréversible.',
  },
  'Yes, confirm receipt': { 'zh-CN': '确认已收货', es: 'Sí, confirmar recepción', fr: 'Oui, confirmer la réception' },
  'Receipt confirmed. Thank you.': { 'zh-CN': '已确认收货，谢谢。', es: 'Recepción confirmada. Gracias.', fr: 'Réception confirmée. Merci.' },
  'Receipt can be confirmed once the order has been shipped.': {
    'zh-CN': '订单发货后方可确认收货。',
    es: 'La recepción se puede confirmar una vez que el pedido haya sido enviado.',
    fr: 'La réception peut être confirmée une fois la commande expédiée.',
  },
  'Delivery completed': { 'zh-CN': '已签收', es: 'Entrega completada', fr: 'Livraison terminée' },
  'Order documents are available to download once published.': {
    'zh-CN': '单据发布后即可下载。',
    es: 'Los documentos del pedido estarán disponibles para descargar una vez publicados.',
    fr: 'Les documents de la commande sont téléchargeables une fois publiés.',
  },
  'No documents are available yet.': {
    'zh-CN': '暂无可下载单据。',
    es: 'Aún no hay documentos disponibles.',
    fr: 'Aucun document disponible pour le moment.',
  },
  'Proforma invoice': { 'zh-CN': '形式发票', es: 'Factura proforma', fr: 'Facture proforma' },
  'Commercial invoice': { 'zh-CN': '商业发票', es: 'Factura comercial', fr: 'Facture commerciale' },
  'Packing list': { 'zh-CN': '装箱单', es: 'Lista de empaque', fr: 'Liste de colisage' },
  'Version {version}': { 'zh-CN': '版本 {version}', es: 'Versión {version}', fr: 'Version {version}' },
  'Download {doc}': { 'zh-CN': '下载{doc}', es: 'Descargar {doc}', fr: 'Télécharger {doc}' },

  // ---- Order timeline nodes (public) ----
  'Progress: order submitted': { 'zh-CN': '进度：订单已提交', es: 'Progreso: pedido enviado', fr: 'Progression : commande soumise' },
  'Progress: order confirmed': { 'zh-CN': '进度：订单已确认', es: 'Progreso: pedido confirmado', fr: 'Progression : commande confirmée' },
  'Progress: payment received': { 'zh-CN': '进度：已收到付款', es: 'Progreso: pago recibido', fr: 'Progression : paiement reçu' },
  'Progress: preparing shipment': { 'zh-CN': '进度：备货中', es: 'Progreso: preparando el envío', fr: 'Progression : préparation de l’expédition' },
  'Progress: shipped': { 'zh-CN': '进度：已发货', es: 'Progreso: enviado', fr: 'Progression : expédié' },
  'Progress: delivered': { 'zh-CN': '进度：已签收', es: 'Progreso: entregado', fr: 'Progression : livré' },
  'Progress: completed': { 'zh-CN': '进度：已完成', es: 'Progreso: completado', fr: 'Progression : terminée' },
  'Progress: cancelled': { 'zh-CN': '进度：已取消', es: 'Progreso: cancelado', fr: 'Progression : annulée' },
  'Progress: updated': { 'zh-CN': '进度：已更新', es: 'Progreso: actualizado', fr: 'Progression : mise à jour' },
  'Timeline could not be loaded.': {
    'zh-CN': '订单进度加载失败。',
    es: 'No se pudo cargar la cronología.',
    fr: 'Impossible de charger la chronologie.',
  },

  // ---- After-sales ----
  'Report an after-sales issue': { 'zh-CN': '登记售后问题', es: 'Informar de una incidencia posventa', fr: 'Signaler un problème après-vente' },
  'After-sales requests': { 'zh-CN': '售后记录', es: 'Solicitudes posventa', fr: 'Demandes après-vente' },
  'No after-sales requests yet.': {
    'zh-CN': '暂无售后记录。',
    es: 'Aún no hay solicitudes posventa.',
    fr: 'Aucune demande après-vente pour le moment.',
  },
  'Describe the issue': { 'zh-CN': '问题说明', es: 'Describa el problema', fr: 'Décrivez le problème' },
  'Issue type': { 'zh-CN': '问题类型', es: 'Tipo de incidencia', fr: 'Type de problème' },
  'Affected item': { 'zh-CN': '问题商品', es: 'Artículo afectado', fr: 'Article concerné' },
  'Affected quantity': { 'zh-CN': '问题数量', es: 'Cantidad afectada', fr: 'Quantité concernée' },
  'Submit request': { 'zh-CN': '提交申请', es: 'Enviar solicitud', fr: 'Envoyer la demande' },
  'Submitting…': { 'zh-CN': '正在提交…', es: 'Enviando…', fr: 'Envoi…' },
  'Your request has been submitted. Our team will review it and follow up.': {
    'zh-CN': '申请已提交，我们会尽快核实并跟进。',
    es: 'Su solicitud ha sido enviada. Nuestro equipo la revisará y le responderá.',
    fr: 'Votre demande a été envoyée. Notre équipe l’examinera et reviendra vers vous.',
  },
  'Please describe the issue and add at least one affected item.': {
    'zh-CN': '请填写问题说明并至少添加一项问题商品。',
    es: 'Describa el problema y añada al menos un artículo afectado.',
    fr: 'Veuillez décrire le problème et ajouter au moins un article concerné.',
  },
  'After-sales requests are reviewed by our team. Returned goods must be received and replacements shipped before a request is completed; any refund follows the separate refund process.': {
    'zh-CN': '售后申请由专人核实处理；退货需实际验收入库、补发需实际出库后才会完成；退款按独立退款流程处理。',
    es: 'Nuestro equipo revisa las solicitudes posventa. La mercancía devuelta debe recibirse y los reemplazos enviarse antes de completar la solicitud; cualquier reembolso sigue su propio proceso.',
    fr: 'Les demandes après-vente sont examinées par notre équipe. Les marchandises retournées doivent être reçues et les remplacements expédiés avant clôture ; tout remboursement suit son propre processus.',
  },
  'After-sales status: submitted': { 'zh-CN': '售后状态：已登记', es: 'Estado posventa: enviada', fr: 'Statut après-vente : envoyée' },
  'After-sales status: under review': { 'zh-CN': '售后状态：审核中', es: 'Estado posventa: en revisión', fr: 'Statut après-vente : en cours d’examen' },
  'After-sales status: processing': { 'zh-CN': '售后状态：处理中', es: 'Estado posventa: en proceso', fr: 'Statut après-vente : en traitement' },
  'After-sales status: completed': { 'zh-CN': '售后状态：已完成', es: 'Estado posventa: completada', fr: 'Statut après-vente : terminée' },
  'After-sales status: closed': { 'zh-CN': '售后状态：已关闭', es: 'Estado posventa: cerrada', fr: 'Statut après-vente : clôturée' },
  'After-sales status: cancelled': { 'zh-CN': '售后状态：已取消', es: 'Estado posventa: cancelada', fr: 'Statut après-vente : annulée' },
  'After-sales status: updated': { 'zh-CN': '售后状态：已更新', es: 'Estado posventa: actualizado', fr: 'Statut après-vente : mis à jour' },
  'Issue: exchange': { 'zh-CN': '问题类型：换货', es: 'Incidencia: cambio', fr: 'Problème : échange' },
  'Issue: return': { 'zh-CN': '问题类型：退货', es: 'Incidencia: devolución', fr: 'Problème : retour' },
  'Issue: short-shipment reship': { 'zh-CN': '问题类型：缺货补发', es: 'Incidencia: reenvío por falta de stock', fr: 'Problème : réexpédition pour manque' },
  'Issue: wrong item': { 'zh-CN': '问题类型：错发', es: 'Incidencia: artículo incorrecto', fr: 'Problème : article erroné' },
  'Issue: damaged': { 'zh-CN': '问题类型：破损', es: 'Incidencia: dañado', fr: 'Problème : endommagé' },
  'Issue: other': { 'zh-CN': '问题类型：其他', es: 'Incidencia: otra', fr: 'Problème : autre' },
  'Reported quantity': { 'zh-CN': '问题数量', es: 'Cantidad informada', fr: 'Quantité signalée' },
  'Handled quantity': { 'zh-CN': '已处理数量', es: 'Cantidad gestionada', fr: 'Quantité traitée' },
  'Submitted on': { 'zh-CN': '登记时间', es: 'Enviada el', fr: 'Envoyée le' },
  'After-sales details could not be loaded.': {
    'zh-CN': '售后详情加载失败。',
    es: 'No se pudieron cargar los detalles posventa.',
    fr: 'Impossible de charger les détails après-vente.',
  },
};

export function listCustomerTransactionKeys(): string[] {
  return Object.keys(TRANSACTION_MESSAGES);
}

/**
 * Four-language lookup: shared `customerMessages` first (reuse), then this
 * domain dictionary, then the English source text (safe fallback).
 */
export function customerTx(
  locale: CustomerLocale,
  english: string,
  values?: Record<string, string | number>
): string {
  let text: string;
  if (hasCustomerMessage(english)) {
    text = customerText(locale, english);
  } else {
    const entry = TRANSACTION_MESSAGES[english];
    text = (locale !== 'en' && entry?.[locale]) || english;
  }
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  );
}

export type CustomerTxEnumKind =
  | 'paymentStatus'
  | 'paymentRecord'
  | 'refundKind'
  | 'logistics'
  | 'transport'
  | 'timelineNode'
  | 'afterSales'
  | 'issueType'
  | 'docType';

const ENUM_KEYS: Record<CustomerTxEnumKind, Record<string, string>> = {
  paymentStatus: {
    UNPAID: 'Payment status: awaiting payment',
    PARTIALLY_PAID: 'Payment status: partially paid',
    PAID: 'Payment status: paid',
    SETTLED: 'Payment status: paid in full',
    OVERPAID: 'Payment status: overpayment recorded',
    REFUNDED: 'Payment status: refunded',
    PROCESSING: 'Payment status: processing',
  },
  paymentRecord: {
    ACTIVE: 'Payment received',
    REVERSED: 'Payment adjusted',
  },
  refundKind: {
    GOODS: 'Goods refund',
    OVERPAYMENT: 'Overpayment refund',
  },
  logistics: {
    PENDING: 'Logistics status: pending',
    IN_TRANSIT: 'Logistics status: in transit',
    DELIVERED: 'Logistics status: delivered',
    EXCEPTION: 'Logistics status: exception',
  },
  transport: {
    Express: 'Transport: express',
    Air: 'Transport: air',
    Sea: 'Transport: sea',
    'Customer Pickup': 'Transport: customer pickup',
    Other: 'Transport: other',
  },
  timelineNode: {
    SUBMITTED: 'Progress: order submitted',
    CONFIRMED: 'Progress: order confirmed',
    PAID: 'Progress: payment received',
    PAYMENT_RECEIVED: 'Progress: payment received',
    PREPARING: 'Progress: preparing shipment',
    READY: 'Progress: preparing shipment',
    SHIPPED: 'Progress: shipped',
    DISPATCHED: 'Progress: shipped',
    DELIVERED: 'Progress: delivered',
    COMPLETED: 'Progress: completed',
    CANCELLED: 'Progress: cancelled',
  },
  afterSales: {
    OPEN: 'After-sales status: submitted',
    IN_REVIEW: 'After-sales status: under review',
    LIABILITY_CONFIRMED: 'After-sales status: processing',
    IN_PROGRESS: 'After-sales status: processing',
    COMPLETED: 'After-sales status: completed',
    REJECTED: 'After-sales status: closed',
    CANCELLED: 'After-sales status: cancelled',
  },
  issueType: {
    EXCHANGE: 'Issue: exchange',
    RETURN: 'Issue: return',
    SHORT_SHIPMENT_RESHIP: 'Issue: short-shipment reship',
    WRONG_ITEM: 'Issue: wrong item',
    DAMAGED: 'Issue: damaged',
    OTHER: 'Issue: other',
  },
  docType: {
    PI: 'Proforma invoice',
    CI: 'Commercial invoice',
    PL: 'Packing list',
  },
};

/** Localize a customer-visible enum; unknown values are never shown raw. */
export function customerTxEnum(
  locale: CustomerLocale,
  kind: CustomerTxEnumKind,
  value: string | null | undefined,
  fallbackKey: string
): string {
  const key = value ? ENUM_KEYS[kind][value] : undefined;
  return customerTx(locale, key ?? fallbackKey);
}
