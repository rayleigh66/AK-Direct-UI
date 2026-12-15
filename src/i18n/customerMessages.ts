import { formatEnglishDate, formatEnglishDateTime } from '../utils/dateDisplay';

export type CustomerLocale = 'en' | 'zh-CN' | 'es' | 'fr';

export const CUSTOMER_LOCALES = ['en', 'zh-CN', 'es', 'fr'] as const;

const messages: Record<string, Partial<Record<CustomerLocale, string>>> = {
  "Language": {
    "zh-CN": "语言",
    "es": "Idioma",
    "fr": "Langue"
  },
  "Catalogue": {
    "zh-CN": "商品目录",
    "es": "Catálogo",
    "fr": "Catalogue"
  },
  "Cart": {
    "zh-CN": "购物车",
    "es": "Carrito",
    "fr": "Panier"
  },
  "Orders": {
    "zh-CN": "订单",
    "es": "Pedidos",
    "fr": "Commandes"
  },
  "Account settings": {
    "zh-CN": "账户设置",
    "es": "Configuración de cuenta",
    "fr": "Paramètres du compte"
  },
  "Sign out": {
    "zh-CN": "退出登录",
    "es": "Cerrar sesión",
    "fr": "Se déconnecter"
  },
  "Sign in": {
    "zh-CN": "登录",
    "es": "Iniciar sesión",
    "fr": "Se connecter"
  },
  "Signing in…": {
    "zh-CN": "登录中…",
    "es": "Iniciando sesión…",
    "fr": "Connexion…"
  },
  "Username or email": {
    "zh-CN": "用户名或邮箱",
    "es": "Usuario o correo electrónico",
    "fr": "Identifiant ou e-mail"
  },
  "Password": {
    "zh-CN": "密码",
    "es": "Contraseña",
    "fr": "Mot de passe"
  },
  "Customer accounts use AK usernames. Internal users use their work email.": {
    "zh-CN": "客户使用 AK 用户名登录，内部员工使用工作邮箱。",
    "es": "Los clientes usan su usuario AK. El personal usa su correo de trabajo.",
    "fr": "Les clients utilisent leur identifiant AK. Le personnel utilise son e-mail professionnel."
  },
  "Password reminder": {
    "zh-CN": "密码安全提醒",
    "es": "Recordatorio de contraseña",
    "fr": "Rappel de mot de passe"
  },
  "We recommend changing your initial password. You can skip and change it later in Account settings.": {
    "zh-CN": "建议修改初始密码。也可以跳过，稍后在账户设置中修改。",
    "es": "Recomendamos cambiar la contraseña inicial. Puede omitir este paso y cambiarla más tarde en la configuración de cuenta.",
    "fr": "Nous recommandons de modifier le mot de passe initial. Vous pouvez ignorer cette étape et le modifier plus tard dans les paramètres du compte."
  },
  "Current password": {
    "zh-CN": "当前密码",
    "es": "Contraseña actual",
    "fr": "Mot de passe actuel"
  },
  "New password": {
    "zh-CN": "新密码",
    "es": "Nueva contraseña",
    "fr": "Nouveau mot de passe"
  },
  "Confirm new password": {
    "zh-CN": "确认新密码",
    "es": "Confirmar nueva contraseña",
    "fr": "Confirmer le nouveau mot de passe"
  },
  "At least 12 characters with a letter and a number.": {
    "zh-CN": "至少12个字符，包含字母及数字。",
    "es": "Al menos 12 caracteres, con una letra y un número.",
    "fr": "Au moins 12 caractères, dont une lettre et un chiffre."
  },
  "Saving…": {
    "zh-CN": "保存中…",
    "es": "Guardando…",
    "fr": "Enregistrement…"
  },
  "Save password": {
    "zh-CN": "保存密码",
    "es": "Guardar contraseña",
    "fr": "Enregistrer le mot de passe"
  },
  "Skip for now": {
    "zh-CN": "暂时跳过",
    "es": "Omitir por ahora",
    "fr": "Ignorer pour le moment"
  },
  "New passwords do not match.": {
    "zh-CN": "两次新密码不一致。",
    "es": "Las nuevas contraseñas no coinciden.",
    "fr": "Les nouveaux mots de passe ne correspondent pas."
  },
  "Signed in as": {
    "zh-CN": "当前账户",
    "es": "Sesión iniciada como",
    "fr": "Connecté en tant que"
  },
  "You are still using your initial password. We recommend changing it.": {
    "zh-CN": "您仍在使用初始密码，建议修改。",
    "es": "Sigue usando la contraseña inicial. Le recomendamos cambiarla.",
    "fr": "Vous utilisez toujours le mot de passe initial. Nous recommandons de le modifier."
  },
  "Change password": {
    "zh-CN": "修改密码",
    "es": "Cambiar contraseña",
    "fr": "Modifier le mot de passe"
  },
  "Password updated.": {
    "zh-CN": "密码已更新。",
    "es": "Contraseña actualizada.",
    "fr": "Mot de passe modifié."
  },
  "Password change failed.": {
    "zh-CN": "密码修改失败。",
    "es": "No se pudo cambiar la contraseña.",
    "fr": "Impossible de modifier le mot de passe."
  },
  "Language could not be saved. Please retry.": {
    "zh-CN": "无法保存语言，请重试。",
    "es": "No se pudo guardar el idioma. Inténtelo de nuevo.",
    "fr": "Impossible d’enregistrer la langue. Réessayez."
  },
  "Loading catalogue…": {
    "zh-CN": "正在加载商品目录…",
    "es": "Cargando catálogo…",
    "fr": "Chargement du catalogue…"
  },
  "No authorised products are published for your company yet.": {
    "zh-CN": "您的企业暂无已发布的授权商品。",
    "es": "Todavía no hay productos autorizados publicados para su empresa.",
    "fr": "Aucun produit autorisé n’est encore publié pour votre entreprise."
  },
  "Wholesale catalogue": {
    "zh-CN": "批发商品目录",
    "es": "Catálogo mayorista",
    "fr": "Catalogue de gros"
  },
  "Authorised products · reference USD prices": {
    "zh-CN": "授权商品 · USD参考价格",
    "es": "Productos autorizados · precios de referencia en USD",
    "fr": "Produits autorisés · prix indicatifs en USD"
  },
  "Search product code or name": {
    "zh-CN": "搜索款号或名称",
    "es": "Buscar código o nombre",
    "fr": "Rechercher un code ou un nom"
  },
  "All brands": {
    "zh-CN": "全部品牌",
    "es": "Todas las marcas",
    "fr": "Toutes les marques"
  },
  "All series": {
    "zh-CN": "全部系列",
    "es": "Todas las series",
    "fr": "Toutes les séries"
  },
  "All features": {
    "zh-CN": "全部功能",
    "es": "Todas las caractéristiques",
    "fr": "Toutes les caractéristiques"
  },
  "Catalogue price and visibility details": {
    "zh-CN": "商品价格及可见范围说明",
    "es": "Detalles de precios y visibilidad",
    "fr": "Détails des prix et de la visibilité"
  },
  "Prices are reference USD wholesale prices in cents. Only products published for your authorised brands are shown.": {
    "zh-CN": "价格为USD批发参考价，以美分计。仅展示授权品牌已发布的商品。",
    "es": "Precios mayoristas de referencia en USD, expresados en centavos. Solo se muestran productos publicados de marcas autorizadas.",
    "fr": "Prix de gros indicatifs en USD, exprimés en cents. Seuls les produits publiés des marques autorisées sont affichés."
  },
  "Unavailable": {
    "zh-CN": "不可用",
    "es": "No disponible",
    "fr": "Indisponible"
  },
  "Restocking": {
    "zh-CN": "补货中",
    "es": "En reposición",
    "fr": "Réapprovisionnement"
  },
  "Order product": {
    "zh-CN": "订购商品",
    "es": "Pedir producto",
    "fr": "Commander le produit"
  },
  "Read-only preview. You can explore quantities, but nothing can be added to a real cart.": {
    "zh-CN": "只读预览。可体验数量操作，但不会加入真实购物车。",
    "es": "Vista previa de solo lectura. Puede probar cantidades, pero no añadir al carrito real.",
    "fr": "Aperçu en lecture seule. Vous pouvez tester les quantités sans modifier un panier réel."
  },
  "Colours": {
    "zh-CN": "颜色",
    "es": "Colores",
    "fr": "Couleurs"
  },
  "Quantity (MOQ 10)": {
    "zh-CN": "数量（起订量10）",
    "es": "Cantidad (mín. 10)",
    "fr": "Quantité (minimum 10)"
  },
  "Preview only": {
    "zh-CN": "仅预览",
    "es": "Solo vista previa",
    "fr": "Aperçu uniquement"
  },
  "Update cart": {
    "zh-CN": "更新购物车",
    "es": "Actualizar carrito",
    "fr": "Mettre à jour le panier"
  },
  "Add to cart": {
    "zh-CN": "加入购物车",
    "es": "Añadir al carrito",
    "fr": "Ajouter au panier"
  },
  "Added to the company shared cart": {
    "zh-CN": "已加入企业共享购物车",
    "es": "Añadido al carrito compartido",
    "fr": "Ajouté au panier partagé"
  },
  "Fewer than 10 PCS available.": {
    "zh-CN": "可售库存不足10件。",
    "es": "Hay menos de 10 unidades disponibles.",
    "fr": "Moins de 10 pièces disponibles."
  },
  "Shared company cart · order requests do not reserve stock.": {
    "zh-CN": "企业共享购物车 · 提交订单不预留库存。",
    "es": "Carrito compartido · las solicitudes no reservan stock.",
    "fr": "Panier partagé · les demandes ne réservent pas le stock."
  },
  "Shared cart and reservation details": {
    "zh-CN": "共享购物车及库存预留说明",
    "es": "Detalles del carrito y la reserva",
    "fr": "Détails du panier et de la réservation"
  },
  "The cart is shared by every account of your company. Submitting an order creates a pending request; it does not reserve stock.": {
    "zh-CN": "企业所有账户共享购物车。提交订单仅创建待确认请求，不预留库存。",
    "es": "Todas las cuentas de su empresa comparten el carrito. Enviar un pedido crea una solicitud pendiente sin reservar stock.",
    "fr": "Tous les comptes de votre entreprise partagent le panier. Envoyer une commande crée une demande en attente sans réserver le stock."
  },
  "Back to catalogue": {
    "zh-CN": "返回商品目录",
    "es": "Volver al catálogo",
    "fr": "Retour au catalogue"
  },
  "No product image": {
    "zh-CN": "暂无商品图片",
    "es": "Sin imagen del producto",
    "fr": "Aucune image du produit"
  },
  "Enlarge image": {
    "zh-CN": "放大图片",
    "es": "Ampliar imagen",
    "fr": "Agrandir l’image"
  },
  "Enlarged product image": {
    "zh-CN": "放大的商品图片",
    "es": "Imagen ampliada del producto",
    "fr": "Image agrandie du produit"
  },
  "Close": {
    "zh-CN": "关闭",
    "es": "Cerrar",
    "fr": "Fermer"
  },
  "Previous image": {
    "zh-CN": "上一张图片",
    "es": "Imagen anterior",
    "fr": "Image précédente"
  },
  "Next image": {
    "zh-CN": "下一张图片",
    "es": "Imagen siguiente",
    "fr": "Image suivante"
  },
  "Product images": {
    "zh-CN": "商品图片",
    "es": "Imágenes del producto",
    "fr": "Images du produit"
  },
  "/ pc · reference USD": {
    "zh-CN": "/ 件 · USD参考价",
    "es": "/ unidad · referencia USD",
    "fr": "/ pièce · référence USD"
  },
  "Order now": {
    "zh-CN": "立即订购",
    "es": "Pedir ahora",
    "fr": "Commander"
  },
  "MOQ: 10 PCS per SKU. Order requests do not reserve stock.": {
    "zh-CN": "每个SKU起订10件。提交订单不预留库存。",
    "es": "Mínimo: 10 unidades por SKU. Las solicitudes no reservan stock.",
    "fr": "Minimum : 10 pièces par SKU. Les demandes ne réservent pas le stock."
  },
  "Material": {
    "zh-CN": "材质",
    "es": "Material",
    "fr": "Matière"
  },
  "Size / capacity": {
    "zh-CN": "尺寸 / 容量",
    "es": "Tamaño / capacidad",
    "fr": "Taille / capacité"
  },
  "Loading your company cart…": {
    "zh-CN": "正在加载企业购物车…",
    "es": "Cargando carrito de su empresa…",
    "fr": "Chargement du panier de votre entreprise…"
  },
  "Order submitted": {
    "zh-CN": "订单已提交",
    "es": "Pedido enviado",
    "fr": "Commande envoyée"
  },
  "AOKING Direct sales will verify quantities, price and stock before confirming. Submitting this request did not reserve stock.": {
    "zh-CN": "业务员将在确认前核实数量、价格和库存。本次提交未预留库存。",
    "es": "El equipo comercial verificará cantidades, precios y stock antes de confirmar. Esta solicitud no ha reservado stock.",
    "fr": "L’équipe commerciale vérifiera les quantités, les prix et le stock avant confirmation. Cette demande n’a pas réservé de stock."
  },
  "Order number": {
    "zh-CN": "订单号",
    "es": "Número de pedido",
    "fr": "Numéro de commande"
  },
  "Total pieces": {
    "zh-CN": "总件数",
    "es": "Total de unidades",
    "fr": "Nombre total de pièces"
  },
  "Reference total": {
    "zh-CN": "参考总额",
    "es": "Total de referencia",
    "fr": "Total indicatif"
  },
  "Expected ship": {
    "zh-CN": "预计发货",
    "es": "Envío previsto",
    "fr": "Expédition prévue"
  },
  "View my orders": {
    "zh-CN": "查看我的订单",
    "es": "Ver mis pedidos",
    "fr": "Voir mes commandes"
  },
  "Continue browsing": {
    "zh-CN": "继续浏览",
    "es": "Seguir navegando",
    "fr": "Continuer la navigation"
  },
  "Company shared cart": {
    "zh-CN": "企业共享购物车",
    "es": "Carrito compartido de la empresa",
    "fr": "Panier partagé de l’entreprise"
  },
  "Clear cart": {
    "zh-CN": "清空购物车",
    "es": "Vaciar carrito",
    "fr": "Vider le panier"
  },
  "Remove every line from the shared company cart?": {
    "zh-CN": "是否删除共享购物车中的全部商品行？",
    "es": "¿Eliminar todas las líneas del carrito compartido?",
    "fr": "Supprimer toutes les lignes du panier partagé ?"
  },
  "Clear everything": {
    "zh-CN": "全部清空",
    "es": "Vaciar todo",
    "fr": "Tout supprimer"
  },
  "Keep cart": {
    "zh-CN": "保留购物车",
    "es": "Conservar carrito",
    "fr": "Conserver le panier"
  },
  "Your company cart is empty.": {
    "zh-CN": "企业购物车为空。",
    "es": "El carrito de su empresa está vacío.",
    "fr": "Le panier de votre entreprise est vide."
  },
  "Browse the catalogue": {
    "zh-CN": "浏览商品目录",
    "es": "Explorar catálogo",
    "fr": "Parcourir le catalogue"
  },
  "Unavailable item": {
    "zh-CN": "不可用商品",
    "es": "Artículo no disponible",
    "fr": "Article indisponible"
  },
  "Remove unavailable item": {
    "zh-CN": "移除不可用商品",
    "es": "Eliminar artículo no disponible",
    "fr": "Supprimer l’article indisponible"
  },
  "/ pc": {
    "zh-CN": "/ 件",
    "es": "/ unidad",
    "fr": "/ pièce"
  },
  "Decrease quantity": {
    "zh-CN": "减少数量",
    "es": "Reducir cantidad",
    "fr": "Diminuer la quantité"
  },
  "Increase quantity": {
    "zh-CN": "增加数量",
    "es": "Aumentar cantidad",
    "fr": "Augmenter la quantité"
  },
  "Save": {
    "zh-CN": "保存",
    "es": "Guardar",
    "fr": "Enregistrer"
  },
  "Delivery requirements": {
    "zh-CN": "交付要求",
    "es": "Requisitos de entrega",
    "fr": "Exigences de livraison"
  },
  "Shipping method": {
    "zh-CN": "运输方式",
    "es": "Método de envío",
    "fr": "Mode d’expédition"
  },
  "Destination country (ISO alpha-3)": {
    "zh-CN": "目的国（ISO 三位代码）",
    "es": "País de destino (ISO alfa-3)",
    "fr": "Pays de destination (ISO alpha-3)"
  },
  "Search by English name or ISO3 code": {
    "zh-CN": "按英文名称或ISO3代码搜索",
    "es": "Buscar por nombre en inglés o código ISO3",
    "fr": "Rechercher par nom anglais ou code ISO3"
  },
  "Expected ship date": {
    "zh-CN": "预计发货日期",
    "es": "Fecha de envío prevista",
    "fr": "Date d’expédition prévue"
  },
  "Packing requirements and notes": {
    "zh-CN": "包装要求及备注",
    "es": "Requisitos de embalaje y notas",
    "fr": "Exigences d’emballage et notes"
  },
  "Packing, labelling or pallet requirements. Do not enter names, phone numbers, emails or street addresses.": {
    "zh-CN": "包装、标签或托盘要求。请勿输入姓名、电话、邮箱或街道地址。",
    "es": "Requisitos de embalaje, etiquetado o palés. No introduzca nombres, teléfonos, correos ni direcciones postales.",
    "fr": "Exigences d’emballage, d’étiquetage ou de palettes. Ne saisissez ni noms, ni téléphones, ni e-mails, ni adresses postales."
  },
  "No contact details or street address detected.": {
    "zh-CN": "未检测到联系方式或街道地址。",
    "es": "No se detectaron datos de contacto ni direcciones postales.",
    "fr": "Aucune coordonnée ni adresse postale détectée."
  },
  "Review and submit order": {
    "zh-CN": "检查并提交订单",
    "es": "Revisar y enviar pedido",
    "fr": "Vérifier et envoyer la commande"
  },
  "Confirm order submission": {
    "zh-CN": "确认提交订单",
    "es": "Confirmar envío del pedido",
    "fr": "Confirmer l’envoi de la commande"
  },
  "Creates a pending order request. Sales verifies the final price.": {
    "zh-CN": "创建待确认订单，业务员将核实最终价格。",
    "es": "Crea una solicitud pendiente. El equipo comercial verifica el precio final.",
    "fr": "Crée une demande en attente. L’équipe commerciale vérifie le prix final."
  },
  "Pending order and reservation details": {
    "zh-CN": "待确认订单及预留说明",
    "es": "Detalles del pedido pendiente y la reserva",
    "fr": "Détails de la commande en attente et de la réservation"
  },
  "Back": {
    "zh-CN": "返回",
    "es": "Volver",
    "fr": "Retour"
  },
  "Submitting…": {
    "zh-CN": "提交中…",
    "es": "Enviando…",
    "fr": "Envoi…"
  },
  "Submit order": {
    "zh-CN": "提交订单",
    "es": "Enviar pedido",
    "fr": "Envoyer la commande"
  },
  "My company orders": {
    "zh-CN": "我的企业订单",
    "es": "Pedidos de mi empresa",
    "fr": "Commandes de mon entreprise"
  },
  "All accounts of your company can see these orders.": {
    "zh-CN": "企业所有账户均可查看这些订单。",
    "es": "Todas las cuentas de su empresa pueden ver estos pedidos.",
    "fr": "Tous les comptes de votre entreprise peuvent voir ces commandes."
  },
  "Refresh": {
    "zh-CN": "刷新",
    "es": "Actualizar",
    "fr": "Actualiser"
  },
  "No orders yet.": {
    "zh-CN": "暂无订单。",
    "es": "Aún no hay pedidos.",
    "fr": "Aucune commande pour le moment."
  },
  "Order": {
    "zh-CN": "订单",
    "es": "Pedido",
    "fr": "Commande"
  },
  "Reference": {
    "zh-CN": "参考",
    "es": "Referencia",
    "fr": "Référence"
  },
  "Buyer": {
    "zh-CN": "采购方",
    "es": "Comprador",
    "fr": "Acheteur"
  },
  "Revision": {
    "zh-CN": "版本",
    "es": "Revisión",
    "fr": "Révision"
  },
  "Qty": {
    "zh-CN": "数量",
    "es": "Cantidad",
    "fr": "Quantité"
  },
  "Sales plan": {
    "zh-CN": "销售方案",
    "es": "Plan comercial",
    "fr": "Proposition commerciale"
  },
  "Price approval": {
    "zh-CN": "价格审批",
    "es": "Aprobación de precio",
    "fr": "Approbation du prix"
  },
  "Buyer acceptance": {
    "zh-CN": "采购方确认",
    "es": "Aceptación del comprador",
    "fr": "Acceptation de l’acheteur"
  },
  "Accept this plan": {
    "zh-CN": "接受此方案",
    "es": "Aceptar este plan",
    "fr": "Accepter cette proposition"
  },
  "Reject and return to sales": {
    "zh-CN": "拒绝并退回业务员",
    "es": "Rechazar y devolver al comercial",
    "fr": "Refuser et renvoyer au commercial"
  },
  "Rejection reason (optional)": {
    "zh-CN": "拒绝原因（选填）",
    "es": "Motivo del rechazo (opcional)",
    "fr": "Motif du refus (facultatif)"
  },
  "Confirmed order": {
    "zh-CN": "已确认订单",
    "es": "Pedido confirmado",
    "fr": "Commande confirmée"
  },
  "Reservation": {
    "zh-CN": "库存预留",
    "es": "Reserva",
    "fr": "Réservation"
  },
  "Expires": {
    "zh-CN": "到期时间",
    "es": "Vencimiento",
    "fr": "Expiration"
  },
  "Hard deadline": {
    "zh-CN": "最晚截止时间",
    "es": "Límite máximo",
    "fr": "Échéance maximale"
  },
  "Approved extension": {
    "zh-CN": "已批准延期",
    "es": "Prórroga aprobada",
    "fr": "Prolongation approuvée"
  },
  "Delivery": {
    "zh-CN": "交付",
    "es": "Entrega",
    "fr": "Livraison"
  },
  "History": {
    "zh-CN": "历史记录",
    "es": "Historial",
    "fr": "Historique"
  },
  "Submitted": {
    "zh-CN": "已提交",
    "es": "Enviado",
    "fr": "Envoyé"
  },
  "Quantities modified": {
    "zh-CN": "数量已修改",
    "es": "Cantidades modificadas",
    "fr": "Quantités modifiées"
  },
  "Cancelled": {
    "zh-CN": "已取消",
    "es": "Cancelado",
    "fr": "Annulé"
  },
  "Save quantity changes": {
    "zh-CN": "保存数量修改",
    "es": "Guardar cambios de cantidad",
    "fr": "Enregistrer les quantités"
  },
  "Cancel order": {
    "zh-CN": "取消订单",
    "es": "Cancelar pedido",
    "fr": "Annuler la commande"
  },
  "Only pending-confirmation orders can be changed or cancelled.": {
    "zh-CN": "仅待确认订单可以修改或取消。",
    "es": "Solo los pedidos pendientes de confirmación pueden modificarse o cancelarse.",
    "fr": "Seules les commandes en attente de confirmation peuvent être modifiées ou annulées."
  },
  "Cancel this pending order? This cannot be undone.": {
    "zh-CN": "取消此待确认订单？此操作无法撤销。",
    "es": "¿Cancelar este pedido pendiente? No se puede deshacer.",
    "fr": "Annuler cette commande en attente ? Cette action est irréversible."
  },
  "Reason (optional, max 500 characters)": {
    "zh-CN": "原因（选填，最多500字符）",
    "es": "Motivo (opcional, máximo 500 caracteres)",
    "fr": "Motif (facultatif, 500 caractères maximum)"
  },
  "Confirm cancellation": {
    "zh-CN": "确认取消",
    "es": "Confirmar cancelación",
    "fr": "Confirmer l’annulation"
  },
  "Keep order": {
    "zh-CN": "保留订单",
    "es": "Conservar pedido",
    "fr": "Conserver la commande"
  },
  "Order details": {
    "zh-CN": "订单详情",
    "es": "Detalles del pedido",
    "fr": "Détails de la commande"
  },
  "Loading order detail…": {
    "zh-CN": "正在加载订单详情…",
    "es": "Cargando detalles del pedido…",
    "fr": "Chargement des détails de la commande…"
  },
  "Loading orders…": {
    "zh-CN": "正在加载订单…",
    "es": "Cargando pedidos…",
    "fr": "Chargement des commandes…"
  },
  "Pending confirmation": {
    "zh-CN": "待确认",
    "es": "Pendiente de confirmación",
    "fr": "En attente de confirmation"
  },
  "Confirmed": {
    "zh-CN": "已确认",
    "es": "Confirmado",
    "fr": "Confirmée"
  },
  "Draft": {
    "zh-CN": "草稿",
    "es": "Borrador",
    "fr": "Brouillon"
  },
  "Payment recorded": {
    "zh-CN": "已收款",
    "es": "Pago registrado",
    "fr": "Paiement enregistré"
  },
  "Preparing shipment": {
    "zh-CN": "备货中",
    "es": "Preparando envío",
    "fr": "Préparation de l’expédition"
  },
  "Shipped": {
    "zh-CN": "已发货",
    "es": "Enviado",
    "fr": "Expédiée"
  },
  "Delivered": {
    "zh-CN": "已送达",
    "es": "Entregado",
    "fr": "Livrée"
  },
  "Completed": {
    "zh-CN": "已完成",
    "es": "Completado",
    "fr": "Terminée"
  },
  "Reservation expired": {
    "zh-CN": "预留已超期",
    "es": "Reserva vencida",
    "fr": "Réservation expirée"
  },
  "Retry": {
    "zh-CN": "重试",
    "es": "Reintentar",
    "fr": "Réessayer"
  },
  "Loading…": {
    "zh-CN": "加载中…",
    "es": "Cargando…",
    "fr": "Chargement…"
  },
  "AOKING Direct — Return to catalogue": {
    "zh-CN": "AOKING Direct — 返回商品目录",
    "es": "AOKING Direct — Volver al catálogo",
    "fr": "AOKING Direct — Retour au catalogue"
  },
  "Customer sections": {
    "zh-CN": "客户功能导航",
    "es": "Secciones del cliente",
    "fr": "Sections client"
  },
  "From {price}": {
    "zh-CN": "起价 {price}",
    "es": "Desde {price}",
    "fr": "À partir de {price}"
  },
  "{count} available": {
    "zh-CN": "{count} 件可售",
    "es": "{count} disponibles",
    "fr": "{count} disponibles"
  },
  "Showing {visible} of {total} authorised products.": {
    "zh-CN": "显示 {visible} / {total} 款授权商品。",
    "es": "Mostrando {visible} de {total} productos autorizados.",
    "fr": "{visible} produits autorisés affichés sur {total}."
  },
  "Every account of {company} sees this cart.": {
    "zh-CN": "{company} 的所有账户均可查看此购物车。",
    "es": "Todas las cuentas de {company} ven este carrito.",
    "fr": "Tous les comptes de {company} voient ce panier."
  },
  "your company": {
    "zh-CN": "您的企业",
    "es": "su empresa",
    "fr": "votre entreprise"
  },
  "lines": {
    "zh-CN": "行",
    "es": "líneas",
    "fr": "lignes"
  },
  "expected ship": {
    "zh-CN": "预计发货",
    "es": "envío previsto",
    "fr": "expédition prévue"
  },
  "In cart:": {
    "zh-CN": "购物车内：",
    "es": "En el carrito:",
    "fr": "Dans le panier :"
  },
  "PCS available": {
    "zh-CN": "件可售",
    "es": "unidades disponibles",
    "fr": "pièces disponibles"
  },
  "pcs available": {
    "zh-CN": "件可售",
    "es": "unidades disponibles",
    "fr": "pièces disponibles"
  },
  "Express": {
    "zh-CN": "快递",
    "es": "Exprés",
    "fr": "Express"
  },
  "Air": {
    "zh-CN": "空运",
    "es": "Aéreo",
    "fr": "Aérien"
  },
  "Sea": {
    "zh-CN": "海运",
    "es": "Marítimo",
    "fr": "Maritime"
  },
  "Customer Pickup": {
    "zh-CN": "客户自提",
    "es": "Recogida por el cliente",
    "fr": "Enlèvement par le client"
  },
  "Other": {
    "zh-CN": "其他",
    "es": "Otro",
    "fr": "Autre"
  },
  "No matching country": {
    "zh-CN": "没有匹配的国家",
    "es": "No hay países coincidentes",
    "fr": "Aucun pays correspondant"
  },
  "Minimum 10 whole PCS per SKU.": {
    "zh-CN": "每个 SKU 至少订购10整件。",
    "es": "Mínimo de 10 unidades enteras por SKU.",
    "fr": "Minimum de 10 pièces entières par SKU."
  },
  "No colour-specific image is available. Showing the product image.": {
    "zh-CN": "暂无该颜色的专属图片，显示商品主图。",
    "es": "No hay imagen específica del color. Se muestra la imagen del producto.",
    "fr": "Aucune image spécifique à cette couleur. Affichage de l’image du produit."
  },
  "The request failed.": {
    "zh-CN": "请求失败。",
    "es": "La solicitud ha fallado.",
    "fr": "La demande a échoué."
  },
  "Reference prices only.": {
    "zh-CN": "仅供参考的价格。",
    "es": "Precios de referencia únicamente.",
    "fr": "Prix indicatifs uniquement."
  },
  "Reference pricing details": {
    "zh-CN": "参考价格说明",
    "es": "Detalles de precios de referencia",
    "fr": "Détails des prix indicatifs"
  },
  "Plan accepted. Sales can now confirm the order.": {
    "zh-CN": "方案已接受，业务员现在可以确认订单。",
    "es": "Plan aceptado. El comercial puede confirmar el pedido.",
    "fr": "Proposition acceptée. Le commercial peut confirmer la commande."
  },
  "Plan returned to sales.": {
    "zh-CN": "方案已退回业务员。",
    "es": "Plan devuelto al comercial.",
    "fr": "Proposition renvoyée au commercial."
  },
  "Order cancelled.": {
    "zh-CN": "订单已取消。",
    "es": "Pedido cancelado.",
    "fr": "Commande annulée."
  },
  "A business administrator must approve this price change before the buyer can accept.": {
    "zh-CN": "采购方接受前，业务经理必须审批此价格变更。",
    "es": "Un administrador comercial debe aprobar este cambio de precio antes de que el comprador pueda aceptarlo.",
    "fr": "Un responsable commercial doit approuver ce changement de prix avant l’acceptation par l’acheteur."
  },
  "This reservation is overdue. Stock is still held and requires an approved extension or release.": {
    "zh-CN": "库存预留已超期，库存仍然锁定，需审批延期或释放。",
    "es": "La reserva ha vencido. El stock sigue reservado y requiere una prórroga o liberación aprobada.",
    "fr": "La réservation est expirée. Le stock reste réservé et nécessite une prolongation ou une libération approuvée."
  },
  "The cart is unavailable.": {
    "zh-CN": "购物车不可用。",
    "es": "El carrito no está disponible.",
    "fr": "Le panier est indisponible."
  },
  "This creates a PENDING_CONFIRMATION order. It does not confirm the order, reserve stock, record payment or arrange shipment. Sales will verify the final price.": {
    "zh-CN": "此操作创建待确认订单，不确认订单、不预留库存、不记录付款或安排发货。业务员将核实最终价格。",
    "es": "Esto crea un pedido pendiente de confirmación. No confirma el pedido, reserva stock, registra pagos ni organiza el envío. El comercial verificará el precio final.",
    "fr": "Cela crée une commande en attente de confirmation. La commande n’est pas confirmée, le stock n’est pas réservé, aucun paiement ni expédition n’est enregistré. Le commercial vérifiera le prix final."
  },
  "Select date": {"zh-CN": "选择日期", "es": "Seleccionar fecha", "fr": "Choisir une date"},
  "Previous month": {"zh-CN": "上个月", "es": "Mes anterior", "fr": "Mois précédent"},
  "Next month": {"zh-CN": "下个月", "es": "Mes siguiente", "fr": "Mois suivant"},
  "Calendar days": {"zh-CN": "日历日期", "es": "Días del calendario", "fr": "Jours du calendrier"},
  "Today": {"zh-CN": "今天", "es": "Hoy", "fr": "Aujourd’hui"},
  "Clear date": {"zh-CN": "清除日期", "es": "Borrar fecha", "fr": "Effacer la date"},
  "{label} calendar": {"zh-CN": "{label}日历", "es": "Calendario: {label}", "fr": "Calendrier : {label}"},
  "Search by country name or ISO3 code": {"zh-CN": "按国家名称或 ISO3 代码搜索", "es": "Buscar por país o código ISO3", "fr": "Rechercher par pays ou code ISO3"},
  "Cart, {count} SKU line": {"zh-CN": "购物车，{count} 个 SKU", "es": "Carrito, {count} línea SKU", "fr": "Panier, {count} ligne SKU"},
  "Cart, {count} SKU lines": {"zh-CN": "购物车，{count} 个 SKU", "es": "Carrito, {count} líneas SKU", "fr": "Panier, {count} lignes SKU"},
  "Quantity for {sku}": {"zh-CN": "{sku} 的数量", "es": "Cantidad de {sku}", "fr": "Quantité de {sku}"},
  "Decrease quantity for {sku}": {"zh-CN": "减少 {sku} 的数量", "es": "Reducir cantidad de {sku}", "fr": "Réduire la quantité de {sku}"},
  "Increase quantity for {sku}": {"zh-CN": "增加 {sku} 的数量", "es": "Aumentar cantidad de {sku}", "fr": "Augmenter la quantité de {sku}"},
  "Remove {sku}": {"zh-CN": "移除 {sku}", "es": "Eliminar {sku}", "fr": "Retirer {sku}"},
  "View image {index}": {"zh-CN": "查看图片 {index}", "es": "Ver imagen {index}", "fr": "Voir l’image {index}"},
  "{product} – image {index} of {total}": {"zh-CN": "{product} – 图片 {index}/{total}", "es": "{product} – imagen {index} de {total}", "fr": "{product} – image {index} sur {total}"},
  "{count} pcs available": {"zh-CN": "可售 {count} 件", "es": "{count} piezas disponibles", "fr": "{count} pièces disponibles"},
  "Only {count} PCS are available for {sku}.": {"zh-CN": "{sku} 仅有 {count} 件可售。", "es": "Solo hay {count} piezas disponibles de {sku}.", "fr": "Seulement {count} pièces disponibles pour {sku}."},
  "Details unavailable": {"zh-CN": "详情不可用", "es": "Detalles no disponibles", "fr": "Détails indisponibles"},
  "Select a shipping method.": {"zh-CN": "请选择运输方式。", "es": "Seleccione un método de envío.", "fr": "Sélectionnez un mode d’expédition."},
  "Select a valid destination country from the ISO alpha-3 list.": {"zh-CN": "请从 ISO alpha-3 列表选择有效的目的国。", "es": "Seleccione un país de destino válido de la lista ISO alpha-3.", "fr": "Sélectionnez un pays de destination valide dans la liste ISO alpha-3."},
  "Choose an expected ship date.": {"zh-CN": "请选择预计发货日期。", "es": "Elija una fecha prevista de envío.", "fr": "Choisissez une date d’expédition prévue."},
  "Expected ship date must use YYYY-MM-DD.": {"zh-CN": "预计发货日期必须为 YYYY-MM-DD。", "es": "La fecha prevista debe tener formato YYYY-MM-DD.", "fr": "La date prévue doit être au format YYYY-MM-DD."},
  "Minimum 10 whole PCS. Use Remove to delete this line.": {"zh-CN": "至少订购10件整数数量。使用移除按钮删除此行。", "es": "Mínimo de 10 piezas enteras. Use Eliminar para borrar esta línea.", "fr": "Minimum de 10 pièces entières. Utilisez Retirer pour supprimer cette ligne."},
  "The quantity could not be saved.": {"zh-CN": "无法保存数量。", "es": "No se pudo guardar la cantidad.", "fr": "La quantité n’a pas pu être enregistrée."},
  "The line could not be removed.": {"zh-CN": "无法移除该行。", "es": "No se pudo eliminar la línea.", "fr": "La ligne n’a pas pu être supprimée."},
  "The cart could not be cleared.": {"zh-CN": "无法清空购物车。", "es": "No se pudo vaciar el carrito.", "fr": "Le panier n’a pas pu être vidé."},
  "Remove unavailable products before submitting.": {"zh-CN": "提交前请移除不可售商品。", "es": "Retire los productos no disponibles antes de enviar.", "fr": "Retirez les produits indisponibles avant l’envoi."},
  "Resolve the quantity errors before submitting.": {"zh-CN": "提交前请修正数量错误。", "es": "Corrija los errores de cantidad antes de enviar.", "fr": "Corrigez les erreurs de quantité avant l’envoi."},
  "Privacy check failed.": {"zh-CN": "隐私检查未通过。", "es": "La comprobación de privacidad ha fallado.", "fr": "La vérification de confidentialité a échoué."},
  "Privacy check: email addresses are not allowed in notes. Contact details are handled offline by sales.": {"zh-CN": "隐私检查：备注中不得填写邮箱。联系方式由业务员线下处理。", "es": "Privacidad: no se permiten correos electrónicos en las notas. El comercial gestiona los datos de contacto fuera del portal.", "fr": "Confidentialité : les adresses e-mail sont interdites dans les notes. Le commercial traite les coordonnées hors du portail."},
  "Privacy check: phone numbers are not allowed in notes. Contact details are handled offline by sales.": {"zh-CN": "隐私检查：备注中不得填写电话号码。联系方式由业务员线下处理。", "es": "Privacidad: no se permiten teléfonos en las notas. El comercial gestiona los datos de contacto fuera del portal.", "fr": "Confidentialité : les numéros de téléphone sont interdits dans les notes. Le commercial traite les coordonnées hors du portail."},
  "Privacy check: street addresses are not allowed. The destination country is selected above; final delivery details are handled offline.": {"zh-CN": "隐私检查：不得填写街道地址。请在上方选择目的国；最终送货资料线下处理。", "es": "Privacidad: no se permiten direcciones postales. Seleccione el país arriba; los detalles finales de entrega se gestionan fuera del portal.", "fr": "Confidentialité : les adresses postales sont interdites. Sélectionnez le pays ci-dessus ; les détails de livraison sont traités hors du portail."},
  "Invalid username or password.": {"zh-CN": "用户名或密码错误。", "es": "Usuario o contraseña incorrectos.", "fr": "Identifiant ou mot de passe incorrect."},
  "Too many failed sign-in attempts. Try again later.": {"zh-CN": "登录失败次数过多，请稍后重试。", "es": "Demasiados intentos fallidos. Inténtelo más tarde.", "fr": "Trop de tentatives de connexion échouées. Réessayez plus tard."},
  "Username and password are required.": {"zh-CN": "请输入用户名和密码。", "es": "Se requieren usuario y contraseña.", "fr": "L’identifiant et le mot de passe sont requis."},
  "Current and new passwords are required.": {"zh-CN": "请输入当前密码及新密码。", "es": "Se requieren la contraseña actual y la nueva.", "fr": "Le mot de passe actuel et le nouveau sont requis."},
  "The new password must differ from the current password.": {"zh-CN": "新密码必须与当前密码不同。", "es": "La nueva contraseña debe ser diferente de la actual.", "fr": "Le nouveau mot de passe doit être différent de l’actuel."},
  "Password is not strong enough.": {"zh-CN": "密码强度不足。", "es": "La contraseña no es lo bastante segura.", "fr": "Le mot de passe n’est pas assez robuste."},
  "Current password is incorrect.": {"zh-CN": "当前密码错误。", "es": "La contraseña actual es incorrecta.", "fr": "Le mot de passe actuel est incorrect."},
  "Your session has expired.": {"zh-CN": "登录会话已过期。", "es": "Su sesión ha caducado.", "fr": "Votre session a expiré."},
  "Please refresh this page.": {"zh-CN": "请刷新此页面。", "es": "Actualice esta página.", "fr": "Actualisez cette page."},
  "Unsupported language.": {"zh-CN": "不支持该语言。", "es": "Idioma no admitido.", "fr": "Langue non prise en charge."},
  "Reference quote based on the current base wholesale price. Customer-tier and promotion pricing, confirmation and stock reservation are handled by sales in Phase 4B-05.": {"zh-CN": "根据当前基础批发价计算参考报价。客户等级、促销价格、订单确认及库存预留由业务员处理（4B-05）。", "es": "Cotización indicativa basada en el precio mayorista base actual. El comercial gestiona los precios por nivel y promociones, la confirmación y la reserva de stock en la fase 4B-05.", "fr": "Devis indicatif fondé sur le prix de gros de base actuel. Le commercial gère les tarifs par niveau, les promotions, la confirmation et la réservation de stock en phase 4B-05."},
  "Order request submitted. Your sales representative will verify quantities and stock before creating a reservation. Submitting does not lock stock.": {"zh-CN": "订单申请已提交。业务员会在预留前核实数量及库存；提交不锁定库存。", "es": "Solicitud de pedido enviada. Su comercial verificará cantidades y stock antes de reservar. El envío no bloquea existencias.", "fr": "Demande de commande envoyée. Votre commercial vérifiera les quantités et le stock avant réservation. L’envoi ne bloque pas le stock."},
  "Order confirmed. Stock is reserved until {date}.": {"zh-CN": "订单已确认。库存预留至 {date}。", "es": "Pedido confirmado. Stock reservado hasta {date}.", "fr": "Commande confirmée. Stock réservé jusqu’au {date}."},
  "The customer cancelled this pending request. Reason: {reason}": {"zh-CN": "客户已取消此待确认订单。原因：{reason}", "es": "El cliente canceló esta solicitud pendiente. Motivo: {reason}", "fr": "Le client a annulé cette demande en attente. Motif : {reason}"},
  "This order was cancelled after an approved full release. Please submit a new order.": {"zh-CN": "此订单在批准全部释放后已取消，请提交新订单。", "es": "El pedido fue cancelado tras aprobarse la liberación total. Envíe un nuevo pedido.", "fr": "La commande a été annulée après approbation de la libération totale. Envoyez une nouvelle commande."},
  "Full release approved by AOKING Direct.": {"zh-CN": "AOKING Direct 已批准全部释放。", "es": "AOKING Direct aprobó la liberación total.", "fr": "AOKING Direct a approuvé la libération totale."},
  "Customer cancelled before confirmation.": {"zh-CN": "客户在确认前取消。", "es": "El cliente canceló antes de la confirmación.", "fr": "Le client a annulé avant confirmation."},
  "Change at least one quantity first.": {"zh-CN": "请先修改至少一项数量。", "es": "Cambie al menos una cantidad primero.", "fr": "Modifiez d’abord au moins une quantité."},
  "Order quantities updated. Reference total recalculated.": {"zh-CN": "订单数量已更新，参考总额已重新计算。", "es": "Cantidades actualizadas. Total indicativo recalculado.", "fr": "Quantités mises à jour. Total indicatif recalculé."},
  "Status note": {"zh-CN": "状态说明", "es": "Nota de estado", "fr": "Note de statut"},
  "Cancellation": {"zh-CN": "取消原因", "es": "Cancelación", "fr": "Annulation"},
  "Update failed.": {"zh-CN": "更新失败。", "es": "La actualización ha fallado.", "fr": "La mise à jour a échoué."},
  "Cancellation failed.": {"zh-CN": "取消失败。", "es": "La cancelación ha fallado.", "fr": "L’annulation a échoué."},
  "The order could not be loaded.": {"zh-CN": "无法加载订单。", "es": "No se pudo cargar el pedido.", "fr": "La commande n’a pas pu être chargée."},
  "Internal users: use your internal email.": {"zh-CN": "内部人员请使用内部邮箱。", "es": "Usuarios internos: utilicen su correo interno.", "fr": "Utilisateurs internes : utilisez votre adresse e-mail interne."},
  "Checking session…": {"zh-CN": "正在检查会话…", "es": "Comprobando sesión…", "fr": "Vérification de la session…"},
  "Plan decision failed.": {"zh-CN":"方案操作失败。","es":"No se pudo responder a la propuesta.","fr":"Impossible de répondre à la proposition."}
};

export function normalizeCustomerLocale(value: unknown): CustomerLocale {
  return CUSTOMER_LOCALES.includes(value as CustomerLocale) ? value as CustomerLocale : 'en';
}

/** English source text is the fallback, not a translation key. Never translate arbitrary data. */
export function customerText(locale: CustomerLocale, english: string): string {
  return locale === 'en' || !Object.prototype.hasOwnProperty.call(messages, english) ? english : messages[english][locale] || english;
}

/** Chinese product metadata is available now; other language metadata falls back to English. */
export function customerContent(locale: CustomerLocale, english: string, chinese?: string | null): string {
  return locale === 'zh-CN' && chinese?.trim() ? chinese : english;
}
export function customerUsd(locale: CustomerLocale, cents: number): string {
  return locale === 'en' ? `$${(cents / 100).toFixed(2)}` : new Intl.NumberFormat(locale, {style: 'currency', currency: 'USD', currencyDisplay: 'code'}).format(cents / 100);
}
export function customerDate(locale: CustomerLocale, value: string | null | undefined, includeTime = false): string {
  if (!value) return '';
  if (locale === 'en') return includeTime ? formatEnglishDateTime(value) : formatEnglishDate(value);
  const date = new Date(value.trim().replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T'));
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC', ...(includeTime ? {hour: 'numeric', minute: '2-digit', timeZoneName: 'short'} as const : {})}).format(date);
}

export function customerMessage(locale: CustomerLocale, english: string, values: Record<string, string | number>): string {
  return customerText(locale, english).replace(/\{(\w+)\}/g, (match, key: string) => Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match);
}

/** Translate only explicitly recognized system messages; never translate user notes. */
export function customerSystemNote(locale: CustomerLocale, english: string): string {
  if (locale === 'en') return english;
  const reservation = /^Order confirmed\. Stock is reserved until (\d{4}-\d{2}-\d{2}T[\d:.]+Z)\.$/.exec(english);
  if (reservation) return customerMessage(locale, 'Order confirmed. Stock is reserved until {date}.', {date: customerDate(locale, reservation[1], true)});
  const cancellation = /^The customer cancelled this pending request\. Reason: ([\s\S]*)$/.exec(english);
  if (cancellation) return customerMessage(locale, 'The customer cancelled this pending request. Reason: {reason}', {reason: cancellation[1]});
  return customerText(locale, english);
}

/** Preserve ISO code and English search aliases; localize only the display name. */
export function customerCountryName(locale: CustomerLocale, code2: string, english: string, chinese: string): string {
  if (locale === 'en') return english;
  if (locale === 'zh-CN') return chinese || english;
  try { return new Intl.DisplayNames([locale], {type: 'region', fallback: 'none'}).of(code2) || english; }
  catch { return english; }
}

export function customerCalendarMonth(locale: CustomerLocale, year: number, month: number): string {
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale, {month: 'long', year: 'numeric', timeZone: 'UTC'}).format(new Date(Date.UTC(year, month, 1)));
}
export function customerCalendarWeekdays(locale: CustomerLocale): string[] {
  const format = new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale, {weekday: 'short', timeZone: 'UTC'});
  return Array.from({length: 7}, (_, day) => locale === 'en' ? ['S','M','T','W','T','F','S'][day] : format.format(new Date(Date.UTC(2026, 0, 4 + day))));
}
