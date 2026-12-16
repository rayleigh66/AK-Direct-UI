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
    "es": "Todas las características",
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
  "{count} line": {
    "zh-CN": "{count} 行",
    "es": "{count} línea",
    "fr": "{count} ligne"
  },
  "{count} lines": {
    "zh-CN": "{count} 行",
    "es": "{count} líneas",
    "fr": "{count} lignes"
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
  "Reference quote based on the current base wholesale price. Customer-tier and promotion pricing, confirmation and stock reservation are handled by sales in Phase 4B-05.": {"zh-CN": "参考报价基于当前基础批发价；最终价格与库存预留由业务员确认。", "es": "Cotización indicativa basada en el precio mayorista base actual. El precio final y la reserva de stock los confirma el comercial.", "fr": "Devis indicatif fondé sur le prix de gros de base actuel. Le prix final et la réservation de stock sont confirmés par le commercial."},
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
  "Plan decision failed.": {"zh-CN":"方案操作失败。","es":"No se pudo responder a la propuesta.","fr":"Impossible de répondre à la proposition."},

  // --- P02.2 four-language closure (task-15) ---
  // Generic UI, catalog filters, validation-ready errors and safe fallbacks.
  "Cancel": {"zh-CN": "取消", "es": "Cancelar", "fr": "Annuler"},
  "updated": {"zh-CN": "更新于", "es": "actualizado", "fr": "mis à jour"},
  "Status updated": {"zh-CN": "状态更新中", "es": "Estado actualizado", "fr": "Statut mis à jour"},
  "Brand": {"zh-CN": "品牌", "es": "Marca", "fr": "Marque"},
  "Series": {"zh-CN": "系列", "es": "Serie", "fr": "Série"},
  "Features": {"zh-CN": "功能", "es": "Características", "fr": "Caractéristiques"},
  "Clear filters": {"zh-CN": "清除筛选", "es": "Borrar filtros", "fr": "Effacer les filtres"},
  "No products match your search or filters.": {"zh-CN": "没有符合当前搜索或筛选条件的商品。", "es": "Ningún producto coincide con su búsqueda o filtros.", "fr": "Aucun produit ne correspond à votre recherche ou à vos filtres."},
  "The action could not be completed. Please try again.": {"zh-CN": "操作未完成，请重试。", "es": "No se pudo completar la acción. Inténtelo de nuevo.", "fr": "L’action n’a pas pu être terminée. Veuillez réessayer."},
  "The request could not be processed. Please try again.": {"zh-CN": "请求未能处理，请重试。", "es": "No se pudo procesar la solicitud. Inténtelo de nuevo.", "fr": "La demande n’a pas pu être traitée. Veuillez réessayer."},
  "Please check the information you entered and try again.": {"zh-CN": "请检查填写的信息后重试。", "es": "Revise la información introducida e inténtelo de nuevo.", "fr": "Veuillez vérifier les informations saisies et réessayer."},
  "Network error. Please check your connection and try again.": {"zh-CN": "网络异常，请检查网络后重试。", "es": "Error de red. Compruebe su conexión e inténtelo de nuevo.", "fr": "Erreur réseau. Vérifiez votre connexion et réessayez."},
  "Please sign in again.": {"zh-CN": "请重新登录。", "es": "Inicie sesión de nuevo.", "fr": "Veuillez vous reconnecter."},
  "Your session has expired. Please sign in again.": {"zh-CN": "您的登录会话已过期，请重新登录。", "es": "Su sesión ha caducado. Inicie sesión de nuevo.", "fr": "Votre session a expiré. Veuillez vous reconnecter."},
  "Your session is no longer valid.": {"zh-CN": "您的登录会话已失效，请重新登录。", "es": "Su sesión ya no es válida. Inicie sesión de nuevo.", "fr": "Votre session n’est plus valide. Veuillez vous reconnecter."},
  "You do not have permission to perform this action.": {"zh-CN": "您当前无权执行此操作。", "es": "No tiene permiso para realizar esta acción.", "fr": "Vous n’êtes pas autorisé à effectuer cette action."},
  "The current account no longer holds the permission required for this action.": {"zh-CN": "当前账户已不再拥有执行此操作的权限。", "es": "La cuenta actual ya no tiene el permiso necesario para esta acción.", "fr": "Le compte actuel ne dispose plus de l’autorisation nécessaire pour cette action."},
  "This request conflicted with an earlier submission. Please refresh and try again.": {"zh-CN": "本次请求与之前的提交冲突，请刷新后重试。", "es": "Esta solicitud entró en conflicto con un envío anterior. Actualice e inténtelo de nuevo.", "fr": "Cette demande est en conflit avec un envoi précédent. Actualisez et réessayez."},
  "A customer company session is required.": {"zh-CN": "请使用客户账户登录后继续。", "es": "Inicie sesión con una cuenta de cliente para continuar.", "fr": "Connectez-vous avec un compte client pour continuer."},
  "Invalid language preference.": {"zh-CN": "语言偏好无效。", "es": "Preferencia de idioma no válida.", "fr": "Préférence de langue non valide."},

  // Cart, catalog and item availability.
  "In cart: {count}": {"zh-CN": "购物车内：{count}", "es": "En el carrito: {count}", "fr": "Dans le panier : {count}"},
  "{count} PCS available": {"zh-CN": "可售 {count} 件", "es": "{count} unidades disponibles", "fr": "{count} pièces disponibles"},
  "Reference quote only, pending sales confirmation.": {"zh-CN": "仅为参考报价，待业务员确认。", "es": "Solo cotización indicativa, pendiente de confirmación comercial.", "fr": "Devis indicatif uniquement, en attente de confirmation commerciale."},
  "This creates a pending order request. It does not confirm the order, reserve stock, record payment or arrange shipment. Sales will verify the final price.": {"zh-CN": "提交后将生成待确认的订单申请，不会确认订单、锁定库存、记录付款或安排发货；最终价格由业务员核实。", "es": "Esto crea una solicitud de pedido pendiente. No confirma el pedido, no reserva existencias, no registra pagos ni organiza el envío. El comercial verificará el precio final.", "fr": "Cela crée une demande de commande en attente. Elle ne confirme pas la commande, ne réserve pas de stock, n’enregistre pas de paiement et n’organise pas l’expédition. Le commercial vérifiera le prix final."},
  "Reference quote based on the current base wholesale price. Final pricing and stock reservation are confirmed by sales.": {"zh-CN": "参考报价基于当前基础批发价；最终价格与库存预留由业务员确认。", "es": "Cotización indicativa basada en el precio mayorista base actual. El precio final y la reserva de stock los confirma el comercial.", "fr": "Devis indicatif fondé sur le prix de gros de base actuel. Le prix final et la réservation de stock sont confirmés par le commercial."},
  "The SKU could not be added to the cart.": {"zh-CN": "无法将该商品加入购物车，请重试。", "es": "No se pudo añadir el artículo al carrito. Inténtelo de nuevo.", "fr": "Impossible d’ajouter l’article au panier. Veuillez réessayer."},
  "The cart could not be loaded.": {"zh-CN": "无法加载购物车，请重试。", "es": "No se pudo cargar el carrito. Inténtelo de nuevo.", "fr": "Le panier n’a pas pu être chargé. Veuillez réessayer."},
  "The cart could not be updated.": {"zh-CN": "购物车更新失败，请重试。", "es": "No se pudo actualizar el carrito. Inténtelo de nuevo.", "fr": "Le panier n’a pas pu être mis à jour. Veuillez réessayer."},
  "The order could not be submitted.": {"zh-CN": "订单提交失败，请重试。", "es": "No se pudo enviar el pedido. Inténtelo de nuevo.", "fr": "La commande n’a pas pu être envoyée. Veuillez réessayer."},
  "This item is currently unavailable.": {"zh-CN": "该商品当前不可订购。", "es": "Este artículo no está disponible en este momento.", "fr": "Cet article n’est pas disponible pour le moment."},
  "This item is not part of the order. Please refresh.": {"zh-CN": "订单中的部分商品已不存在，请刷新后重试。", "es": "Uno de los artículos ya no forma parte de este pedido. Actualice.", "fr": "Un des articles ne fait plus partie de cette commande. Actualisez."},
  "Please check the quantities and try again.": {"zh-CN": "请检查数量后重试。", "es": "Revise las cantidades e inténtelo de nuevo.", "fr": "Veuillez vérifier les quantités et réessayer."},
  "This product is no longer published.": {"zh-CN": "该商品已下架，暂不可订购。", "es": "Este producto ya no está publicado.", "fr": "Ce produit n’est plus publié."},
  "This SKU is discontinued.": {"zh-CN": "该规格已停售。", "es": "Esta variante ya no está disponible.", "fr": "Cette déclinaison n’est plus proposée."},
  "Your company is no longer authorized for this brand.": {"zh-CN": "您的企业已不再获授权销售该品牌。", "es": "Su empresa ya no está autorizada para esta marca.", "fr": "Votre entreprise n’est plus autorisée pour cette marque."},
  "Only {count} PCS are currently available for this line.": {"zh-CN": "该行当前仅可售 {count} 件。", "es": "Solo hay {count} unidades disponibles para esta línea.", "fr": "Seulement {count} pièces sont disponibles pour cette ligne."},
  "Only {count} PCS are currently available for {sku}.": {"zh-CN": "{sku} 当前仅可售 {count} 件。", "es": "Solo hay {count} unidades disponibles de {sku}.", "fr": "Seulement {count} pièces disponibles pour {sku}."},
  "Some items do not have enough stock. Please review the quantities.": {"zh-CN": "部分商品库存不足，请核对数量。", "es": "Algunos artículos no tienen existencias suficientes. Revise las cantidades.", "fr": "Certains articles n’ont pas assez de stock. Vérifiez les quantités."},
  "Some items do not meet the minimum order quantity.": {"zh-CN": "部分商品未达到最小起订量，请核对数量。", "es": "Algunos artículos no alcanzan la cantidad mínima de pedido. Revise las cantidades.", "fr": "Certains articles n’atteignent pas la quantité minimale de commande. Vérifiez les quantités."},

  // Customer-visible order enums (plan / price approval / acceptance / reservation / timeline).
  "Plan status: submitted": {"zh-CN": "方案已提交，待买方确认", "es": "Propuesta enviada, pendiente de confirmación del comprador", "fr": "Proposition soumise, en attente de confirmation de l’acheteur"},
  "Plan status: accepted": {"zh-CN": "买方已接受方案", "es": "Propuesta aceptada por el comprador", "fr": "Proposition acceptée par l’acheteur"},
  "Plan status: returned": {"zh-CN": "方案已退回业务员", "es": "Propuesta devuelta al comercial", "fr": "Proposition renvoyée au commercial"},
  "Plan status: superseded": {"zh-CN": "方案已被新版本替代", "es": "Propuesta sustituida por una versión más reciente", "fr": "Proposition remplacée par une version plus récente"},
  "Plan status: confirmed": {"zh-CN": "方案已确认", "es": "Propuesta confirmada", "fr": "Proposition confirmée"},
  "Price approval: not required": {"zh-CN": "无需改价审批", "es": "No requiere aprobación de precio", "fr": "Aucune validation de prix requise"},
  "Price approval: pending": {"zh-CN": "待业务管理员审批", "es": "Pendiente de aprobación comercial", "fr": "En attente de validation commerciale"},
  "Price approval: approved": {"zh-CN": "改价已批准", "es": "Cambio de precio aprobado", "fr": "Modification de prix approuvée"},
  "Price approval: declined": {"zh-CN": "改价已驳回", "es": "Cambio de precio rechazado", "fr": "Modification de prix refusée"},
  "Price approval: superseded": {"zh-CN": "改价审批已失效", "es": "Aprobación de precio sustituida", "fr": "Validation de prix remplacée"},
  "Buyer decision: accepted": {"zh-CN": "买方已接受", "es": "Aceptada por el comprador", "fr": "Acceptée par l’acheteur"},
  "Buyer decision: declined": {"zh-CN": "买方已拒绝", "es": "Rechazada por el comprador", "fr": "Refusée par l’acheteur"},
  "Reservation: active": {"zh-CN": "预占有效", "es": "Reserva activa", "fr": "Réservation active"},
  "Reservation: expired": {"zh-CN": "预占已过期", "es": "Reserva caducada", "fr": "Réservation expirée"},
  "Reservation: released": {"zh-CN": "预占已释放", "es": "Reserva liberada", "fr": "Réservation libérée"},
  "Order timeline: submitted": {"zh-CN": "已提交订单申请", "es": "Solicitud de pedido enviada", "fr": "Demande de commande envoyée"},
  "Order timeline: quantities updated": {"zh-CN": "数量已修改", "es": "Cantidades actualizadas", "fr": "Quantités mises à jour"},
  "Order timeline: cancelled by customer": {"zh-CN": "客户已取消", "es": "Cancelado por el cliente", "fr": "Annulée par le client"},
  "Order timeline: cancelled by AOKING Direct": {"zh-CN": "AOKING Direct 已取消", "es": "Cancelado por AOKING Direct", "fr": "Annulée par AOKING Direct"},
  "Order timeline: plan submitted": {"zh-CN": "方案已提交", "es": "Propuesta enviada", "fr": "Proposition soumise"},
  "Order timeline: plan accepted": {"zh-CN": "买方已接受方案", "es": "Propuesta aceptada por el comprador", "fr": "Proposition acceptée par l’acheteur"},
  "Order timeline: plan returned": {"zh-CN": "方案已退回业务员", "es": "Propuesta devuelta al comercial", "fr": "Proposition renvoyée au commercial"},
  "Order timeline: price approved": {"zh-CN": "改价已批准", "es": "Cambio de precio aprobado", "fr": "Modification de prix approuvée"},
  "Order timeline: price declined": {"zh-CN": "改价已驳回", "es": "Cambio de precio rechazado", "fr": "Modification de prix refusée"},
  "Order timeline: confirmed": {"zh-CN": "订单已确认并预占库存", "es": "Pedido confirmado y stock reservado", "fr": "Commande confirmée et stock réservé"},
  "Order timeline: reservation expired": {"zh-CN": "预占已过期", "es": "Reserva caducada", "fr": "Réservation expirée"},
  "Order timeline: reservation extended": {"zh-CN": "预占已延期", "es": "Reserva prorrogada", "fr": "Réservation prolongée"},
  "Order timeline: reservation released": {"zh-CN": "预占已释放，订单已取消", "es": "Reserva liberada y pedido cancelado", "fr": "Réservation libérée et commande annulée"},

  // Plan notices previously missing from the dictionary.
  "The price change was declined. Sales must submit a new price state.": {"zh-CN": "改价已被驳回，业务员需重新提交价格方案。", "es": "El cambio de precio fue rechazado. El comercial debe enviar un nuevo estado de precios.", "fr": "La modification de prix a été refusée. Le commercial doit soumettre un nouvel état de prix."},
  "The buyer returned this plan to sales.": {"zh-CN": "买方已将方案退回业务员。", "es": "El comprador devolvió la propuesta al comercial.", "fr": "L’acheteur a renvoyé la proposition au commercial."},
  "A plan is active. Reject it or cancel the order to return to sales.": {"zh-CN": "当前方案生效中。请拒绝方案或取消订单以退回业务员。", "es": "Hay una propuesta activa. Rechácela o cancele el pedido para devolverlo al comercial.", "fr": "Une proposition est active. Refusez-la ou annulez la commande pour la renvoyer au commercial."},

  // Password policy and account state (P08/P09 backend wording).
  "Password must be at least 12 characters.": {"zh-CN": "密码至少需要 12 个字符。", "es": "La contraseña debe tener al menos 12 caracteres.", "fr": "Le mot de passe doit contenir au moins 12 caractères."},
  "Password must be at least 15 characters.": {"zh-CN": "未启用两步验证时，密码至少需要 15 个字符。", "es": "Sin la verificación en dos pasos activada, la contraseña debe tener al menos 15 caracteres.", "fr": "Sans la validation en deux étapes activée, le mot de passe doit contenir au moins 15 caractères."},
  "Password must be at most 128 characters.": {"zh-CN": "密码最多 128 个字符。", "es": "La contraseña debe tener como máximo 128 caracteres.", "fr": "Le mot de passe ne doit pas dépasser 128 caractères."},
  "Password must contain at least one letter and one number.": {"zh-CN": "密码必须至少包含一个字母和一个数字。", "es": "La contraseña debe contener al menos una letra y un número.", "fr": "Le mot de passe doit contenir au moins une lettre et un chiffre."},
  "Password must not contain the username.": {"zh-CN": "密码不能包含用户名。", "es": "La contraseña no puede contener el nombre de usuario.", "fr": "Le mot de passe ne doit pas contenir l’identifiant."},
  "The customer company or account is no longer active.": {"zh-CN": "您的企业或账户已停用。", "es": "Su empresa o cuenta ya no está activa.", "fr": "Votre entreprise ou votre compte n’est plus actif."},
  "The customer account or company is not active.": {"zh-CN": "该客户账户或企业未启用。", "es": "La cuenta de cliente o la empresa no está activa.", "fr": "Le compte client ou l’entreprise n’est pas actif."},
  "The customer company is not active.": {"zh-CN": "您的企业已停用。", "es": "Su empresa no está activa.", "fr": "Votre entreprise n’est pas active."},
  "The customer account is not active.": {"zh-CN": "您的账户已停用。", "es": "Su cuenta no está activa.", "fr": "Votre compte n’est pas actif."},

  // Order / plan / acceptance / cart conflict messages.
  "This account is not an active buyer confirmation account for the company.": {"zh-CN": "当前账户不是本企业有效的采购确认账户，无法确认方案。", "es": "Esta cuenta no es una cuenta activa de confirmación de compras de la empresa.", "fr": "Ce compte n’est pas un compte actif de confirmation d’achat pour l’entreprise."},
  "This order is no longer pending confirmation.": {"zh-CN": "该订单已不是在待确认状态。", "es": "Este pedido ya no está pendiente de confirmación.", "fr": "Cette commande n’est plus en attente de confirmation."},
  "The plan changed. Reload and review the latest version.": {"zh-CN": "方案已更新，请刷新并查看最新版本。", "es": "La propuesta ha cambiado. Actualice y revise la última versión.", "fr": "La proposition a changé. Actualisez et consultez la dernière version."},
  "The current plan is not awaiting acceptance.": {"zh-CN": "当前方案不在待确认状态。", "es": "La propuesta actual no está pendiente de aceptación.", "fr": "La proposition actuelle n’est pas en attente d’acceptation."},
  "The current plan is missing.": {"zh-CN": "当前方案不存在，请刷新后重试。", "es": "La propuesta actual no existe. Actualice e inténtelo de nuevo.", "fr": "La proposition actuelle est introuvable. Actualisez et réessayez."},
  "The current plan has not been accepted by the buyer confirmer.": {"zh-CN": "当前方案尚未获得采购确认账户接受。", "es": "La propuesta actual aún no ha sido aceptada por la cuenta de confirmación de compras.", "fr": "La proposition actuelle n’a pas encore été acceptée par le compte de confirmation d’achat."},
  "The plan acceptance is missing, stale or invalidated. The current authorized account must accept again.": {"zh-CN": "方案接受记录已失效，需由当前授权账户重新接受。", "es": "La aceptación de la propuesta falta, está obsoleta o fue invalidada. La cuenta autorizada actual debe aceptar de nuevo.", "fr": "L’acceptation de la proposition est absente, obsolète ou invalidée. Le compte autorisé actuel doit accepter à nouveau."},
  "The acceptance does not belong to this company.": {"zh-CN": "该接受记录不属于本企业。", "es": "La aceptación no pertenece a esta empresa.", "fr": "L’acceptation n’appartient pas à cette entreprise."},
  "The price change on this plan is still awaiting business approval.": {"zh-CN": "该方案的改价仍在等待业务管理员审批。", "es": "El cambio de precio de esta propuesta sigue pendiente de aprobación comercial.", "fr": "La modification de prix de cette proposition est toujours en attente de validation commerciale."},
  "The price change on this plan was declined. Sales must submit a new plan.": {"zh-CN": "该方案的改价已被驳回，业务员需重新提交方案。", "es": "El cambio de precio de esta propuesta fue rechazado. El comercial debe enviar una nueva propuesta.", "fr": "La modification de prix de cette proposition a été refusée. Le commercial doit soumettre une nouvelle proposition."},
  "This plan has already been accepted.": {"zh-CN": "该方案已被接受。", "es": "Esta propuesta ya ha sido aceptada.", "fr": "Cette proposition a déjà été acceptée."},
  "A newer plan version exists. Reload before deciding.": {"zh-CN": "方案已有新版本，请刷新后查看最新方案。", "es": "Existe una versión más reciente de la propuesta. Actualice antes de decidir.", "fr": "Une version plus récente de la proposition existe. Actualisez avant de décider."},
  "The order changed in another session. Reload and retry.": {"zh-CN": "订单已在其他会话中更新，请刷新后重试。", "es": "El pedido cambió en otra sesión. Actualice e inténtelo de nuevo.", "fr": "La commande a été modifiée dans une autre session. Actualisez et réessayez."},
  "Only an order pending confirmation can be changed.": {"zh-CN": "仅待确认订单可以修改。", "es": "Solo se pueden modificar pedidos pendientes de confirmación.", "fr": "Seules les commandes en attente de confirmation peuvent être modifiées."},
  "Only an order pending confirmation can be cancelled here.": {"zh-CN": "仅待确认订单可以在此取消。", "es": "Solo se pueden cancelar aquí pedidos pendientes de confirmación.", "fr": "Seules les commandes en attente de confirmation peuvent être annulées ici."},
  "A sales plan is active for this order. Reject the plan or wait for the salesperson to replace it before changing quantities.": {"zh-CN": "该订单已有生效中的销售方案。请先拒绝方案或等待业务员更新方案后再修改数量。", "es": "Hay una propuesta comercial activa para este pedido. Rechace la propuesta o espere a que el comercial la sustituya antes de cambiar las cantidades.", "fr": "Une proposition commerciale est active pour cette commande. Refusez-la ou attendez que le commercial la remplace avant de modifier les quantités."},
  "The supplied quantities are unchanged.": {"zh-CN": "提交的数量没有变化。", "es": "Las cantidades enviadas no han cambiado.", "fr": "Les quantités fournies sont inchangées."},
  "The company cart changed in another session. Review the latest cart and submit again.": {"zh-CN": "购物车已在其他会话中更新，请查看最新购物车后重新提交。", "es": "El carrito cambió en otra sesión. Revise el carrito más reciente y vuelva a enviar.", "fr": "Le panier a été modifié dans une autre session. Consultez le panier le plus récent et renvoyez."},
  "The company cart changed in another session. The latest cart has been returned.": {"zh-CN": "购物车已在其他会话中更新，已加载最新购物车。", "es": "El carrito cambió en otra sesión. Se ha cargado el carrito más reciente.", "fr": "Le panier a été modifié dans une autre session. Le panier le plus récent a été chargé."},
  "The company cart is empty.": {"zh-CN": "企业购物车为空。", "es": "El carrito de la empresa está vacío.", "fr": "Le panier de l’entreprise est vide."},
  "The daily order-number sequence is exhausted. Please try again tomorrow.": {"zh-CN": "今日订单号已用尽，请明天再试。", "es": "La secuencia diaria de números de pedido se ha agotado. Inténtelo de nuevo mañana.", "fr": "La séquence quotidienne des numéros de commande est épuisée. Veuillez réessayer demain."},
  "That SKU is not in the company cart.": {"zh-CN": "该规格不在企业购物车中。", "es": "Esa variante no está en el carrito de la empresa.", "fr": "Cette déclinaison n’est pas dans le panier de l’entreprise."},
  "SKU not found.": {"zh-CN": "未找到该规格。", "es": "No se encontró la variante.", "fr": "Déclinaison introuvable."},
  "Order not found.": {"zh-CN": "未找到该订单。", "es": "No se encontró el pedido.", "fr": "Commande introuvable."},
  "This reservation was already released.": {"zh-CN": "库存预留已释放，请刷新订单状态。", "es": "La reserva ya fue liberada. Actualice el pedido.", "fr": "La réservation a déjà été libérée. Actualisez la commande."},
  "SKU {sku} is discontinued.": {"zh-CN": "规格 {sku} 已停售。", "es": "La variante {sku} ya no está disponible.", "fr": "La déclinaison {sku} n’est plus proposée."},
  "SKU {sku} is no longer available.": {"zh-CN": "规格 {sku} 已不可订购。", "es": "La variante {sku} ya no está disponible.", "fr": "La déclinaison {sku} n’est plus disponible."},
  "SKU {sku} requires at least 10 PCS.": {"zh-CN": "规格 {sku} 至少需要 10 件。", "es": "La variante {sku} requiere al menos 10 unidades.", "fr": "La déclinaison {sku} nécessite au moins 10 pièces."},
  "SKU {sku} only has {available} PCS available; {quantity} PCS cannot be ordered.": {"zh-CN": "规格 {sku} 当前仅可售 {available} 件，无法订购 {quantity} 件。", "es": "La variante {sku} solo tiene {available} unidades disponibles; no se pueden pedir {quantity} unidades.", "fr": "La déclinaison {sku} ne dispose que de {available} pièces ; {quantity} pièces ne peuvent pas être commandées."},
  "Your company is no longer authorized for the brand of {sku}.": {"zh-CN": "您的企业已不再获授权销售 {sku} 所属品牌。", "es": "Su empresa ya no está autorizada para la marca de {sku}.", "fr": "Votre entreprise n’est plus autorisée pour la marque de {sku}."},
  "Product for {sku} is no longer published.": {"zh-CN": "{sku} 所属商品已下架。", "es": "El producto de {sku} ya no está publicado.", "fr": "Le produit de {sku} n’est plus publié."},

  "Tier discount and promotions are not available for this item.": {"zh-CN": "该商品暂不适用等级折扣与促销。", "es": "El descuento de nivel y las promociones no están disponibles para este artículo.", "fr": "La remise de niveau et les promotions ne s’appliquent pas à cet article."},
  "Some items are not eligible for tier discounts or promotions.": {"zh-CN": "部分商品不适用等级折扣与促销。", "es": "Algunos artículos no son elegibles para descuentos de nivel ni promociones.", "fr": "Certains articles ne sont pas éligibles aux remises de niveau ni aux promotions."},
  "You qualify for {tier}.": {"zh-CN": "您已符合升级至 {tier} 的条件。", "es": "Cumple los requisitos para {tier}.", "fr": "Vous remplissez les conditions pour {tier}."},
  "Prices were updated when the order request was submitted. The order shows the latest reference total.": {"zh-CN": "提交订单申请时价格已更新，订单显示的是最新参考总额。", "es": "Los precios se actualizaron al enviar la solicitud. El pedido muestra el total de referencia más reciente.", "fr": "Les prix ont été mis à jour lors de l’envoi de la demande. La commande affiche le total indicatif le plus récent."},

  // --- P23/P27/P28 customer finance / fulfilment / after-sales panels (merged from v1Finance domain dictionary, task-18) ---
  "Payment & refunds": {"zh-CN": "付款与退款", "es": "Pagos y reembolsos", "fr": "Paiements et remboursements"},
  "Fulfilment & delivery": {"zh-CN": "履约与物流", "es": "Preparación y entrega", "fr": "Préparation et livraison"},
  "After-sales service": {"zh-CN": "售后服务", "es": "Servicio posventa", "fr": "Service après-vente"},
  "Order documents": {"zh-CN": "订单单据", "es": "Documentos del pedido", "fr": "Documents de la commande"},
  "Order progress": {"zh-CN": "订单进度", "es": "Progreso del pedido", "fr": "Progression de la commande"},
  "Download": {"zh-CN": "下载", "es": "Descargar", "fr": "Télécharger"},
  "Amount due": {"zh-CN": "应付金额", "es": "Importe a pagar", "fr": "Montant dû"},
  "Paid": {"zh-CN": "已付", "es": "Pagado", "fr": "Payé"},
  "Paid to date": {"zh-CN": "已付金额", "es": "Pagado hasta la fecha", "fr": "Payé à ce jour"},
  "Refunded": {"zh-CN": "已退款", "es": "Reembolsado", "fr": "Remboursé"},
  "Outstanding": {"zh-CN": "未结清", "es": "Pendiente", "fr": "Solde dû"},
  "Overpayment recorded": {"zh-CN": "已记录超付", "es": "Sobrepago registrado", "fr": "Trop-perçu enregistré"},
  "Payment records": {"zh-CN": "付款记录", "es": "Registros de pago", "fr": "Historique des paiements"},
  "Refund records": {"zh-CN": "退款记录", "es": "Registros de reembolso", "fr": "Historique des remboursements"},
  "No payment records yet.": {"zh-CN": "暂无付款记录。", "es": "Aún no hay registros de pago.", "fr": "Aucun paiement enregistré pour le moment."},
  "No refund records yet.": {"zh-CN": "暂无退款记录。", "es": "Aún no hay registros de reembolso.", "fr": "Aucun remboursement enregistré pour le moment."},
  "Payment records appear here after our finance team confirms the receipt of funds.": {"zh-CN": "财务确认到账后，付款记录会显示在这里。", "es": "Los registros de pago aparecen aquí una vez que nuestro equipo financiero confirma la recepción de los fondos.", "fr": "Les paiements apparaissent ici dès que notre équipe financière confirme la réception des fonds."},
  "Amounts are shown in USD. This view only shows payments and refunds for this order.": {"zh-CN": "金额以美元显示。此视图仅显示本订单的付款与退款记录。", "es": "Los importes se muestran en USD. Esta vista solo muestra pagos y reembolsos de este pedido.", "fr": "Les montants sont affichés en USD. Cette vue présente uniquement les paiements et remboursements de cette commande."},
  "Payment status: awaiting payment": {"zh-CN": "付款状态：待付款", "es": "Estado de pago: pendiente de pago", "fr": "Statut de paiement : en attente de paiement"},
  "Payment status: partially paid": {"zh-CN": "付款状态：部分付款", "es": "Estado de pago: pago parcial", "fr": "Statut de paiement : partiellement payé"},
  "Payment status: paid": {"zh-CN": "付款状态：已付款", "es": "Estado de pago: pagado", "fr": "Statut de paiement : payé"},
  "Payment status: paid in full": {"zh-CN": "付款状态：已结清", "es": "Estado de pago: pagado en su totalidad", "fr": "Statut de paiement : intégralement payé"},
  "Payment status: overpayment recorded": {"zh-CN": "付款状态：已记录超付", "es": "Estado de pago: sobrepago registrado", "fr": "Statut de paiement : trop-perçu enregistré"},
  "Payment status: refunded": {"zh-CN": "付款状态：已退款", "es": "Estado de pago: reembolsado", "fr": "Statut de paiement : remboursé"},
  "Payment status: processing": {"zh-CN": "付款状态：处理中", "es": "Estado de pago: en proceso", "fr": "Statut de paiement : en cours de traitement"},
  "Payment status: updated": {"zh-CN": "付款状态：已更新", "es": "Estado de pago: actualizado", "fr": "Statut de paiement : mis à jour"},
  "Payment received": {"zh-CN": "已到账", "es": "Pago recibido", "fr": "Paiement reçu"},
  "Payment adjusted": {"zh-CN": "付款已调整", "es": "Pago ajustado", "fr": "Paiement ajusté"},
  "Applied to this order": {"zh-CN": "计入本订单", "es": "Aplicado a este pedido", "fr": "Imputé à cette commande"},
  "Recorded as overpayment": {"zh-CN": "记录为超付", "es": "Registrado como sobrepago", "fr": "Enregistré comme trop-perçu"},
  "Goods refund": {"zh-CN": "商品退款", "es": "Reembolso de mercancía", "fr": "Remboursement de marchandises"},
  "Overpayment refund": {"zh-CN": "超付退款", "es": "Reembolso de sobrepago", "fr": "Remboursement du trop-perçu"},
  "Refund completed": {"zh-CN": "退款已完成", "es": "Reembolso completado", "fr": "Remboursement effectué"},
  "Payment details could not be loaded.": {"zh-CN": "付款详情加载失败。", "es": "No se pudieron cargar los detalles de pago.", "fr": "Impossible de charger les détails du paiement."},
  "Delivery progress": {"zh-CN": "物流进度", "es": "Progreso de la entrega", "fr": "Suivi de la livraison"},
  "No delivery updates yet.": {"zh-CN": "暂无物流进度。", "es": "Aún no hay novedades de entrega.", "fr": "Aucune mise à jour de livraison pour le moment."},
  "Tracking information": {"zh-CN": "物流信息", "es": "Información de seguimiento", "fr": "Informations de suivi"},
  "No tracking information has been registered yet.": {"zh-CN": "尚未登记物流信息。", "es": "Aún no se ha registrado información de seguimiento.", "fr": "Aucune information de suivi n’a encore été enregistrée."},
  "Transport mode": {"zh-CN": "运输方式", "es": "Modo de transporte", "fr": "Mode de transport"},
  "Carrier": {"zh-CN": "承运商", "es": "Transportista", "fr": "Transporteur"},
  "Forwarder": {"zh-CN": "货代", "es": "Agente de carga", "fr": "Transitaire"},
  "Tracking number": {"zh-CN": "运单号", "es": "Número de seguimiento", "fr": "Numéro de suivi"},
  "Estimated arrival": {"zh-CN": "预计送达", "es": "Llegada estimada", "fr": "Arrivée estimée"},
  "Delivery status": {"zh-CN": "物流状态", "es": "Estado de la entrega", "fr": "Statut de la livraison"},
  "Track shipment": {"zh-CN": "查看物流", "es": "Seguir el envío", "fr": "Suivre l’expédition"},
  "Logistics status: pending": {"zh-CN": "物流状态：待发运", "es": "Estado logístico: pendiente", "fr": "Statut logistique : en attente"},
  "Logistics status: in transit": {"zh-CN": "物流状态：运输中", "es": "Estado logístico: en tránsito", "fr": "Statut logistique : en transit"},
  "Logistics status: delivered": {"zh-CN": "物流状态：已送达", "es": "Estado logístico: entregado", "fr": "Statut logistique : livré"},
  "Logistics status: exception": {"zh-CN": "物流状态：异常", "es": "Estado logístico: incidencia", "fr": "Statut logistique : incident"},
  "Logistics status: updated": {"zh-CN": "物流状态：已更新", "es": "Estado logístico: actualizado", "fr": "Statut logistique : mis à jour"},
  "Transport: express": {"zh-CN": "运输方式：快递", "es": "Transporte: exprés", "fr": "Transport : express"},
  "Transport: air": {"zh-CN": "运输方式：空运", "es": "Transporte: aéreo", "fr": "Transport : aérien"},
  "Transport: sea": {"zh-CN": "运输方式：海运", "es": "Transporte: marítimo", "fr": "Transport : maritime"},
  "Transport: customer pickup": {"zh-CN": "运输方式：客户自提", "es": "Transporte: recogida por el cliente", "fr": "Transport : retrait par le client"},
  "Transport: other": {"zh-CN": "运输方式：其他", "es": "Transporte: otro", "fr": "Transport : autre"},
  "Confirm receipt": {"zh-CN": "确认收货", "es": "Confirmar recepción", "fr": "Confirmer la réception"},
  "Confirm you have received the goods?": {"zh-CN": "确认已收到货物？", "es": "¿Confirma que ha recibido la mercancía?", "fr": "Confirmez-vous avoir reçu les marchandises ?"},
  "This confirms that your company has received the full order. It cannot be undone.": {"zh-CN": "此操作确认贵司已收到整单货物，确认后不可撤回。", "es": "Esto confirma que su empresa ha recibido el pedido completo. No se puede deshacer.", "fr": "Cela confirme que votre entreprise a reçu la commande complète. Cette action est irréversible."},
  "Yes, confirm receipt": {"zh-CN": "确认已收货", "es": "Sí, confirmar recepción", "fr": "Oui, confirmer la réception"},
  "Receipt confirmed. Thank you.": {"zh-CN": "已确认收货，谢谢。", "es": "Recepción confirmada. Gracias.", "fr": "Réception confirmée. Merci."},
  "Receipt can be confirmed once the order has been shipped.": {"zh-CN": "订单发货后方可确认收货。", "es": "La recepción se puede confirmar una vez que el pedido haya sido enviado.", "fr": "La réception peut être confirmée une fois la commande expédiée."},
  "Delivery completed": {"zh-CN": "已签收", "es": "Entrega completada", "fr": "Livraison terminée"},
  "Order documents are available to download once published.": {"zh-CN": "单据发布后即可下载。", "es": "Los documentos del pedido estarán disponibles para descargar una vez publicados.", "fr": "Les documents de la commande sont téléchargeables une fois publiés."},
  "No documents are available yet.": {"zh-CN": "暂无可下载单据。", "es": "Aún no hay documentos disponibles.", "fr": "Aucun document disponible pour le moment."},
  "Proforma invoice": {"zh-CN": "形式发票", "es": "Factura proforma", "fr": "Facture proforma"},
  "Commercial invoice": {"zh-CN": "商业发票", "es": "Factura comercial", "fr": "Facture commerciale"},
  "Packing list": {"zh-CN": "装箱单", "es": "Lista de empaque", "fr": "Liste de colisage"},
  "Version {version}": {"zh-CN": "版本 {version}", "es": "Versión {version}", "fr": "Version {version}"},
  "Download {doc}": {"zh-CN": "下载{doc}", "es": "Descargar {doc}", "fr": "Télécharger {doc}"},
  "Progress: order submitted": {"zh-CN": "进度：订单已提交", "es": "Progreso: pedido enviado", "fr": "Progression : commande soumise"},
  "Progress: order confirmed": {"zh-CN": "进度：订单已确认", "es": "Progreso: pedido confirmado", "fr": "Progression : commande confirmée"},
  "Progress: payment received": {"zh-CN": "进度：已收到付款", "es": "Progreso: pago recibido", "fr": "Progression : paiement reçu"},
  "Progress: preparing shipment": {"zh-CN": "进度：备货中", "es": "Progreso: preparando el envío", "fr": "Progression : préparation de l’expédition"},
  "Progress: shipped": {"zh-CN": "进度：已发货", "es": "Progreso: enviado", "fr": "Progression : expédié"},
  "Progress: delivered": {"zh-CN": "进度：已签收", "es": "Progreso: entregado", "fr": "Progression : livré"},
  "Progress: completed": {"zh-CN": "进度：已完成", "es": "Progreso: completado", "fr": "Progression : terminée"},
  "Progress: cancelled": {"zh-CN": "进度：已取消", "es": "Progreso: cancelado", "fr": "Progression : annulée"},
  "Progress: updated": {"zh-CN": "进度：已更新", "es": "Progreso: actualizado", "fr": "Progression : mise à jour"},
  "Timeline could not be loaded.": {"zh-CN": "订单进度加载失败。", "es": "No se pudo cargar la cronología.", "fr": "Impossible de charger la chronologie."},
  "Report an after-sales issue": {"zh-CN": "登记售后问题", "es": "Informar de una incidencia posventa", "fr": "Signaler un problème après-vente"},
  "After-sales requests": {"zh-CN": "售后记录", "es": "Solicitudes posventa", "fr": "Demandes après-vente"},
  "No after-sales requests yet.": {"zh-CN": "暂无售后记录。", "es": "Aún no hay solicitudes posventa.", "fr": "Aucune demande après-vente pour le moment."},
  "Describe the issue": {"zh-CN": "问题说明", "es": "Describa el problema", "fr": "Décrivez le problème"},
  "Issue type": {"zh-CN": "问题类型", "es": "Tipo de incidencia", "fr": "Type de problème"},
  "Affected item": {"zh-CN": "问题商品", "es": "Artículo afectado", "fr": "Article concerné"},
  "Affected quantity": {"zh-CN": "问题数量", "es": "Cantidad afectada", "fr": "Quantité concernée"},
  "Submit request": {"zh-CN": "提交申请", "es": "Enviar solicitud", "fr": "Envoyer la demande"},
  "Your request has been submitted. Our team will review it and follow up.": {"zh-CN": "申请已提交，我们会尽快核实并跟进。", "es": "Su solicitud ha sido enviada. Nuestro equipo la revisará y le responderá.", "fr": "Votre demande a été envoyée. Notre équipe l’examinera et reviendra vers vous."},
  "Please describe the issue and add at least one affected item.": {"zh-CN": "请填写问题说明并至少添加一项问题商品。", "es": "Describa el problema y añada al menos un artículo afectado.", "fr": "Veuillez décrire le problème et ajouter au moins un article concerné."},
  "After-sales requests are reviewed by our team. Returned goods must be received and replacements shipped before a request is completed; any refund follows the separate refund process.": {"zh-CN": "售后申请由专人核实处理；退货需实际验收入库、补发需实际出库后才会完成；退款按独立退款流程处理。", "es": "Nuestro equipo revisa las solicitudes posventa. La mercancía devuelta debe recibirse y los reemplazos enviarse antes de completar la solicitud; cualquier reembolso sigue su propio proceso.", "fr": "Les demandes après-vente sont examinées par notre équipe. Les marchandises retournées doivent être reçues et les remplacements expédiés avant clôture ; tout remboursement suit son propre processus."},
  "After-sales status: submitted": {"zh-CN": "售后状态：已登记", "es": "Estado posventa: enviada", "fr": "Statut après-vente : envoyée"},
  "After-sales status: under review": {"zh-CN": "售后状态：审核中", "es": "Estado posventa: en revisión", "fr": "Statut après-vente : en cours d’examen"},
  "After-sales status: processing": {"zh-CN": "售后状态：处理中", "es": "Estado posventa: en proceso", "fr": "Statut après-vente : en traitement"},
  "After-sales status: completed": {"zh-CN": "售后状态：已完成", "es": "Estado posventa: completada", "fr": "Statut après-vente : terminée"},
  "After-sales status: closed": {"zh-CN": "售后状态：已关闭", "es": "Estado posventa: cerrada", "fr": "Statut après-vente : clôturée"},
  "After-sales status: cancelled": {"zh-CN": "售后状态：已取消", "es": "Estado posventa: cancelada", "fr": "Statut après-vente : annulée"},
  "After-sales status: updated": {"zh-CN": "售后状态：已更新", "es": "Estado posventa: actualizado", "fr": "Statut après-vente : mis à jour"},
  "Issue: exchange": {"zh-CN": "问题类型：换货", "es": "Incidencia: cambio", "fr": "Problème : échange"},
  "Issue: return": {"zh-CN": "问题类型：退货", "es": "Incidencia: devolución", "fr": "Problème : retour"},
  "Issue: short-shipment reship": {"zh-CN": "问题类型：缺货补发", "es": "Incidencia: reenvío por falta de stock", "fr": "Problème : réexpédition pour manque"},
  "Issue: wrong item": {"zh-CN": "问题类型：错发", "es": "Incidencia: artículo incorrecto", "fr": "Problème : article erroné"},
  "Issue: damaged": {"zh-CN": "问题类型：破损", "es": "Incidencia: dañado", "fr": "Problème : endommagé"},
  "Issue: other": {"zh-CN": "问题类型：其他", "es": "Incidencia: otra", "fr": "Problème : autre"},
  "Reported quantity": {"zh-CN": "问题数量", "es": "Cantidad informada", "fr": "Quantité signalée"},
  "Handled quantity": {"zh-CN": "已处理数量", "es": "Cantidad gestionada", "fr": "Quantité traitée"},
  "Submitted on": {"zh-CN": "登记时间", "es": "Enviada el", "fr": "Envoyée le"},
  "After-sales details could not be loaded.": {"zh-CN": "售后详情加载失败。", "es": "No se pudieron cargar los detalles posventa.", "fr": "Impossible de charger les détails après-vente."},
  // --- P13 tier progress and P15 effective pricing (task-27) ---
  "Your customer tier": {"zh-CN": "您的客户等级", "es": "Su nivel de cliente", "fr": "Votre niveau client"},
  "Current tier": {"zh-CN": "当前等级", "es": "Nivel actual", "fr": "Niveau actuel"},
  "Tier discount": {"zh-CN": "等级折扣", "es": "Descuento de nivel", "fr": "Remise de niveau"},
  "Tier discount: {rate}": {"zh-CN": "等级折扣：{rate}", "es": "Descuento de nivel: {rate}", "fr": "Remise de niveau : {rate}"},
  "Rolling effective purchase": {"zh-CN": "滚动有效采购额", "es": "Compra efectiva acumulada", "fr": "Achats effectifs sur la période"},
  "Effective purchase in the last {months} months": {"zh-CN": "近 {months} 个月有效采购额", "es": "Compra efectiva de los últimos {months} meses", "fr": "Achats effectifs des {months} derniers mois"},
  "Spend {amount} more to reach {tier}": {"zh-CN": "再采购 {amount} 可升级至 {tier}", "es": "Compre {amount} más para alcanzar {tier}", "fr": "Dépensez encore {amount} pour atteindre {tier}"},
  "You are at the highest tier.": {"zh-CN": "您已是最高等级。", "es": "Ya está en el nivel más alto.", "fr": "Vous avez atteint le niveau le plus élevé."},
  "Next tier": {"zh-CN": "下一等级", "es": "Siguiente nivel", "fr": "Niveau suivant"},
  "Tier protection": {"zh-CN": "等级保护", "es": "Protección de nivel", "fr": "Protection du niveau"},
  "No-purchase downgrade review after {months} months without a purchase": {"zh-CN": "连续 {months} 个月无采购后进入降级评估", "es": "Revisión de descenso tras {months} meses sin compras", "fr": "Examen d’un éventuel abaissement après {months} mois sans achat"},
  "Downgrade reviews run at most once every {months} months": {"zh-CN": "降级评估每 {months} 个月最多一次", "es": "Las revisiones de descenso se realizan como máximo cada {months} meses", "fr": "Les examens d’abaissement ont lieu au plus une fois tous les {months} mois"},
  "Next review": {"zh-CN": "下次评估", "es": "Próxima revisión", "fr": "Prochain examen"},
  "Last purchase": {"zh-CN": "最近采购", "es": "Última compra", "fr": "Dernier achat"},
  "Tier since": {"zh-CN": "等级生效时间", "es": "Nivel desde", "fr": "Niveau depuis"},
  "Effective purchase is based on settled orders, approved offline purchases and actual refunds in the rolling window.": {"zh-CN": "有效采购额按滚动窗口内的已核销订单、已批准线下采购与实际退款计算。", "es": "La compra efectiva se basa en pedidos liquidados, compras offline aprobadas y reembolsos reales dentro de la ventana móvil.", "fr": "Les achats effectifs reposent sur les commandes réglées, les achats hors ligne approuvés et les remboursements réels de la période glissante."},
  "No purchase history yet.": {"zh-CN": "暂无采购记录。", "es": "Aún no hay historial de compras.", "fr": "Aucun historique d’achat pour le moment."},
  "Your tier will be shown after your first settled order.": {"zh-CN": "您的等级将在首笔订单核销后显示。", "es": "Su nivel se mostrará tras la liquidación de su primer pedido.", "fr": "Votre niveau s’affichera après le règlement de votre première commande."},
  "Tier details are not available right now.": {"zh-CN": "等级信息暂时无法加载。", "es": "La información de nivel no está disponible en este momento.", "fr": "Les informations de niveau ne sont pas disponibles pour le moment."},
  "Show tier details": {"zh-CN": "查看等级详情", "es": "Ver detalles del nivel", "fr": "Afficher les détails du niveau"},
  "Hide tier details": {"zh-CN": "收起等级详情", "es": "Ocultar detalles del nivel", "fr": "Masquer les détails du niveau"},
  "Tier details": {"zh-CN": "等级详情", "es": "Detalles del nivel", "fr": "Détails du niveau"},
  "As of {date}": {"zh-CN": "截至 {date}", "es": "A fecha de {date}", "fr": "Au {date}"},
  "Tier progress": {"zh-CN": "等级进度", "es": "Progreso de nivel", "fr": "Progression du niveau"},
  "Loading tier details…": {"zh-CN": "正在加载等级信息…", "es": "Cargando información del nivel…", "fr": "Chargement des informations de niveau…"},
  "Tier details could not be loaded.": {"zh-CN": "等级信息加载失败。", "es": "No se pudo cargar la información del nivel.", "fr": "Impossible de charger les informations de niveau."},
  "Not available": {"zh-CN": "暂无数据", "es": "No disponible", "fr": "Non disponible"},
  "Progress to {tier}": {"zh-CN": "升级至 {tier} 的进度", "es": "Progreso hacia {tier}", "fr": "Progression vers {tier}"},
  "Tier: {tier}": {"zh-CN": "等级：{tier}", "es": "Nivel: {tier}", "fr": "Niveau : {tier}"},
  "Your price": {"zh-CN": "您的价格", "es": "Su precio", "fr": "Votre prix"},
  "Reference price": {"zh-CN": "参考价", "es": "Precio de referencia", "fr": "Prix indicatif"},
  "Base price": {"zh-CN": "基础价", "es": "Precio base", "fr": "Prix de base"},
  "Promotion": {"zh-CN": "促销", "es": "Promoción", "fr": "Promotion"},
  "Tier + promotion": {"zh-CN": "等级折扣与促销", "es": "Nivel + promoción", "fr": "Niveau + promotion"},
  "You save": {"zh-CN": "您节省", "es": "Ahorra", "fr": "Vous économisez"},
  "You save {amount}": {"zh-CN": "您节省 {amount}", "es": "Ahorra {amount}", "fr": "Vous économisez {amount}"},
  "Price details": {"zh-CN": "价格明细", "es": "Detalles del precio", "fr": "Détails du prix"},
  "Price details for {sku}": {"zh-CN": "{sku} 的价格明细", "es": "Detalles del precio de {sku}", "fr": "Détails du prix pour {sku}"},
  "Price source: base price": {"zh-CN": "价格来源：基础价", "es": "Origen del precio: precio base", "fr": "Origine du prix : prix de base"},
  "Price source: tier discount": {"zh-CN": "价格来源：等级折扣", "es": "Origen del precio: descuento de nivel", "fr": "Origine du prix : remise de niveau"},
  "Price source: promotion": {"zh-CN": "价格来源：促销", "es": "Origen del precio: promoción", "fr": "Origine du prix : promotion"},
  "Price source: tier and promotion": {"zh-CN": "价格来源：等级折扣与促销", "es": "Origen del precio: nivel y promoción", "fr": "Origine du prix : niveau et promotion"},
  "Price source: confirmed with sales": {"zh-CN": "价格来源：业务员确认价", "es": "Origen del precio: confirmado con el comercial", "fr": "Origine du prix : confirmé avec le commercial"},
  "Prices shown include your tier discount and active promotions.": {"zh-CN": "价格已包含您的等级折扣与生效中的促销。", "es": "Los precios mostrados incluyen su descuento de nivel y las promociones activas.", "fr": "Les prix affichés incluent votre remise de niveau et les promotions en cours."},
  "Prices shown include your tier discount and active promotions. Final prices are confirmed by sales before the order is confirmed.": {"zh-CN": "价格已包含您的等级折扣与生效中的促销；最终价格由业务员在确认订单前核实。", "es": "Los precios mostrados incluyen su descuento de nivel y las promociones activas. El comercial confirma los precios finales antes de confirmar el pedido.", "fr": "Les prix affichés incluent votre remise de niveau et les promotions en cours. Le commercial confirme les prix définitifs avant la confirmation de la commande."},
  "Prices may change before the order is confirmed. If the price changes, sales will submit a revised plan for your acceptance.": {"zh-CN": "订单确认前价格可能变动；如价格发生变化，业务员将提交新方案供您接受。", "es": "Los precios pueden cambiar antes de confirmar el pedido. Si cambian, el comercial enviará una propuesta revisada para su aceptación.", "fr": "Les prix peuvent changer avant la confirmation. En cas de changement, le commercial soumettra une proposition révisée à votre acceptation."},
  "Prices are current reference prices. Sales will verify the final price.": {"zh-CN": "当前为参考价，业务员将核实最终价格。", "es": "Precios de referencia vigentes. El comercial verificará el precio final.", "fr": "Prix indicatifs actuels. Le commercial vérifiera le prix final."},
  "This price includes your current tier discount.": {"zh-CN": "该价格已包含您当前的等级折扣。", "es": "Este precio incluye su descuento de nivel actual.", "fr": "Ce prix inclut votre remise de niveau actuelle."},
  "Promotion applied: {name}": {"zh-CN": "已应用促销：{name}", "es": "Promoción aplicada: {name}", "fr": "Promotion appliquée : {name}"},
  "Tier discount applied": {"zh-CN": "已应用等级折扣", "es": "Descuento de nivel aplicado", "fr": "Remise de niveau appliquée"},
  "Promotion applied": {"zh-CN": "已应用促销", "es": "Promoción aplicada", "fr": "Promotion appliquée"},
  "Your tier price": {"zh-CN": "您的等级价", "es": "Su precio de nivel", "fr": "Votre prix de niveau"},
  "Tier price": {"zh-CN": "等级价", "es": "Precio de nivel", "fr": "Prix de niveau"},
  "Promotion price": {"zh-CN": "促销价", "es": "Precio promocional", "fr": "Prix promotionnel"},
  "Price changed": {"zh-CN": "价格已变动", "es": "El precio ha cambiado", "fr": "Le prix a changé"},
  "The price changed since you added this item. Review the latest price before submitting.": {"zh-CN": "自您加入该商品后价格已变动，请核对最新价格后再提交。", "es": "El precio ha cambiado desde que añadió este artículo. Revise el precio más reciente antes de enviar.", "fr": "Le prix a changé depuis l’ajout de cet article. Vérifiez le dernier prix avant l’envoi."},
  "Prices were updated. Please review the latest cart before submitting.": {"zh-CN": "价格已更新，请核对最新购物车后再提交。", "es": "Los precios se han actualizado. Revise el carrito más reciente antes de enviar.", "fr": "Les prix ont été mis à jour. Consultez le panier le plus récent avant de l’envoyer."},
  "The price of one or more items changed and needs to be reviewed again. Please refresh the order or contact your sales representative.": {"zh-CN": "部分商品价格已变动，需要重新核对。请刷新订单或联系您的业务员。", "es": "El precio de uno o más artículos ha cambiado y debe revisarse de nuevo. Actualice el pedido o contacte con su comercial.", "fr": "Le prix d’un ou plusieurs articles a changé et doit être vérifié à nouveau. Actualisez la commande ou contactez votre commercial."},
  "Price update": {"zh-CN": "价格更新", "es": "Actualización de precio", "fr": "Mise à jour du prix"},
  "Effective price": {"zh-CN": "生效价", "es": "Precio vigente", "fr": "Prix applicable"},
  "Reference prices are based on the current base wholesale price.": {"zh-CN": "参考价基于当前基础批发价。", "es": "Los precios de referencia se basan en el precio mayorista base actual.", "fr": "Les prix indicatifs sont fondés sur le prix de gros de base actuel."},
  "Promotion: {name}": {"zh-CN": "促销：{name}", "es": "Promoción: {name}", "fr": "Promotion : {name}"},
  "Authorised products · your prices": {"zh-CN": "授权商品 · 您的价格", "es": "Productos autorizados · sus precios", "fr": "Produits autorisés · vos prix"},
  // --- P32 quick order (task-28) ---
  "Search authorised published products by product code, name or colour.": {"zh-CN": "按商品款号、名称或颜色搜索已授权且已发布的商品。", "es": "Busque productos autorizados y publicados por código, nombre o color.", "fr": "Recherchez les produits autorisés et publiés par code, nom ou couleur."},
  "Searching…": {"zh-CN": "搜索中…", "es": "Buscando…", "fr": "Recherche…"},
  "SKU search results": {"zh-CN": "SKU 搜索结果", "es": "Resultados de búsqueda de SKU", "fr": "Résultats de recherche de SKU"},
  "Search by product code, name or colour": {"zh-CN": "按商品款号、名称或颜色搜索", "es": "Buscar por código de producto, nombre o color", "fr": "Rechercher par code produit, nom ou couleur"},
  "The list could not be checked. Please retry.": {"zh-CN": "清单校验失败，请重试。", "es": "No se pudo comprobar la lista. Inténtelo de nuevo.", "fr": "La liste n’a pas pu être vérifiée. Veuillez réessayer."},
  "Add {sku} to selection": {"zh-CN": "将 {sku} 加入待订清单", "es": "Añadir {sku} a la selección", "fr": "Ajouter {sku} à la sélection"},
  "Quick order": {"zh-CN": "快速订货", "es": "Pedido rápido", "fr": "Commande rapide"},
  "Order faster by reordering history, searching SKUs or pasting a list. Current prices, MOQ, stock and brand authorisation are rechecked on every preview and when adding to the cart; historical prices are never reused.": {"zh-CN": "可通过历史复购、搜索 SKU 或粘贴清单快速订货。每次预览及加入购物车时都会重新校验当前价格、起订量、库存与品牌授权；不沿用历史成交价。", "es": "Haga pedidos más rápido repitiendo su historial, buscando SKU o pegando una lista. Los precios actuales, la cantidad mínima, el stock y la autorización de marca se vuelven a comprobar en cada vista previa y al añadir al carrito; los precios históricos nunca se reutilizan.", "fr": "Commandez plus vite en reprenant votre historique, en recherchant des SKU ou en collant une liste. Les prix actuels, la quantité minimale, le stock et l’autorisation de marque sont revérifiés à chaque aperçu et lors de l’ajout au panier ; les prix historiques ne sont jamais réutilisés."},
  "Reorder history": {"zh-CN": "历史复购", "es": "Historial de reposición", "fr": "Historique de réachat"},
  "Search SKUs": {"zh-CN": "搜索 SKU", "es": "Buscar SKU", "fr": "Rechercher des SKU"},
  "Paste a list": {"zh-CN": "粘贴清单", "es": "Pegar una lista", "fr": "Coller une liste"},
  "Reorder from history": {"zh-CN": "从历史订单复购", "es": "Repetir desde el historial", "fr": "Réacheter depuis l’historique"},
  "No confirmed orders yet.": {"zh-CN": "暂无已确认订单。", "es": "Aún no hay pedidos confirmados.", "fr": "Aucune commande confirmée pour le moment."},
  "Your confirmed order history will appear here for quick reordering.": {"zh-CN": "已确认的订单会显示在这里，便于快速复购。", "es": "Su historial de pedidos confirmados aparecerá aquí para reposición rápida.", "fr": "Votre historique de commandes confirmées apparaîtra ici pour un réachat rapide."},
  "Last ordered: {date}": {"zh-CN": "最近订购：{date}", "es": "Último pedido: {date}", "fr": "Dernière commande : {date}"},
  "Last paid {amount} (reference only)": {"zh-CN": "上次成交价 {amount}（仅供参考）", "es": "Último precio pagado {amount} (solo referencia)", "fr": "Dernier prix payé {amount} (à titre indicatif)"},
  "Last paid price is for reference only and is not reused.": {"zh-CN": "上次成交价仅供参考，不会沿用。", "es": "El último precio pagado es solo de referencia y no se reutiliza.", "fr": "Le dernier prix payé est indicatif et n’est pas réutilisé."},
  "Search by SKU, product name or colour": {"zh-CN": "按 SKU、商品名称或颜色搜索", "es": "Buscar por SKU, nombre del producto o color", "fr": "Rechercher par SKU, nom du produit ou couleur"},
  "No matching SKUs are available for your company.": {"zh-CN": "贵企业暂无可匹配的 SKU。", "es": "No hay SKU disponibles que coincidan para su empresa.", "fr": "Aucun SKU correspondant n’est disponible pour votre entreprise."},
  "Add to selection": {"zh-CN": "加入待订清单", "es": "Añadir a la selección", "fr": "Ajouter à la sélection"},
  "Added to selection": {"zh-CN": "已加入待订清单", "es": "Añadido a la selección", "fr": "Ajouté à la sélection"},
  "Colour": {"zh-CN": "颜色", "es": "Color", "fr": "Couleur"},
  "Product": {"zh-CN": "商品", "es": "Producto", "fr": "Produit"},
  "SKU": {"zh-CN": "SKU", "es": "SKU", "fr": "SKU"},
  "Paste one SKU per line as SKU,quantity (quantity optional, defaults to MOQ 10). Maximum 500 rows. Lines starting with # and header rows are ignored.": {"zh-CN": "每行一个 SKU，可写为“SKU,数量”（数量可省略，默认按起订量 10 计）。最多 500 行；以 # 开头的行与表头行会被忽略。", "es": "Pegue un SKU por línea como SKU,cantidad (la cantidad es opcional; por defecto, cantidad mínima 10). Máximo 500 filas. Las líneas que empiezan por # y las cabeceras se ignoran.", "fr": "Collez un SKU par ligne au format SKU,quantité (quantité facultative ; par défaut, quantité minimale 10). 500 lignes maximum. Les lignes commençant par # et les en-têtes sont ignorés."},
  "Check list": {"zh-CN": "校验清单", "es": "Comprobar lista", "fr": "Vérifier la liste"},
  "The list is empty. Paste at least one SKU code.": {"zh-CN": "清单为空，请至少粘贴一个 SKU 编码。", "es": "La lista está vacía. Pegue al menos un código SKU.", "fr": "La liste est vide. Collez au moins un code SKU."},
  "Import errors ({count})": {"zh-CN": "导入错误（{count}）", "es": "Errores de importación ({count})", "fr": "Erreurs d’importation ({count})"},
  "Row {row}: {message}": {"zh-CN": "第 {row} 行：{message}", "es": "Fila {row}: {message}", "fr": "Ligne {row} : {message}"},
  "Unknown SKU code: {sku}.": {"zh-CN": "未知 SKU 编码：{sku}。", "es": "Código SKU desconocido: {sku}.", "fr": "Code SKU inconnu : {sku}."},
  "Invalid SKU code format.": {"zh-CN": "SKU 编码格式无效。", "es": "Formato de código SKU no válido.", "fr": "Format de code SKU non valide."},
  "Invalid quantity.": {"zh-CN": "数量无效。", "es": "Cantidad no válida.", "fr": "Quantité non valide."},
  "Row {row} could not be imported.": {"zh-CN": "第 {row} 行无法导入。", "es": "No se pudo importar la fila {row}.", "fr": "La ligne {row} n’a pas pu être importée."},
  "Your selection": {"zh-CN": "待订清单", "es": "Su selección", "fr": "Votre sélection"},
  "Current price": {"zh-CN": "当前价格", "es": "Precio actual", "fr": "Prix actuel"},
  "Quantity": {"zh-CN": "数量", "es": "Cantidad", "fr": "Quantité"},
  "MOQ {count}": {"zh-CN": "起订量 {count}", "es": "Cantidad mínima {count}", "fr": "Quantité minimale {count}"},
  "Available: {count} PCS": {"zh-CN": "可售：{count} PCS", "es": "Disponible: {count} PCS", "fr": "Disponible : {count} PCS"},
  "Remove": {"zh-CN": "移除", "es": "Quitar", "fr": "Retirer"},
  "Recheck prices": {"zh-CN": "重新核价", "es": "Volver a comprobar precios", "fr": "Revérifier les prix"},
  "Checking current prices…": {"zh-CN": "正在核对当前价格…", "es": "Comprobando precios actuales…", "fr": "Vérification des prix actuels…"},
  "Estimated total": {"zh-CN": "预估合计", "es": "Total estimado", "fr": "Total estimé"},
  "Eligible lines": {"zh-CN": "可订行数", "es": "Líneas válidas", "fr": "Lignes éligibles"},
  "Blocked lines": {"zh-CN": "受阻行数", "es": "Líneas bloqueadas", "fr": "Lignes bloquées"},
  "All lines are eligible at current prices and stock.": {"zh-CN": "全部行均符合当前价格与库存条件。", "es": "Todas las líneas son válidas con los precios y el stock actuales.", "fr": "Toutes les lignes sont valides aux prix et au stock actuels."},
  "Fix the blocked lines or remove them before adding to the cart.": {"zh-CN": "请先修正或移除受阻行，再加入购物车。", "es": "Corrija o quite las líneas bloqueadas antes de añadir al carrito.", "fr": "Corrigez ou retirez les lignes bloquées avant d’ajouter au panier."},
  "Adding to cart…": {"zh-CN": "正在加入购物车…", "es": "Añadiendo al carrito…", "fr": "Ajout au panier…"},
  "Prices are current reference prices; final prices are confirmed by sales. Submitting an order request does not reserve stock.": {"zh-CN": "以上为当前参考价，最终价格由业务员确认；提交订单申请不锁定库存。", "es": "Los precios mostrados son precios de referencia actuales; el comercial confirma los precios finales. Enviar una solicitud de pedido no reserva stock.", "fr": "Les prix affichés sont des prix indicatifs actuels ; le commercial confirme les prix définitifs. L’envoi d’une demande de commande ne réserve pas de stock."},
  "Current prices and stock are rechecked when adding to the cart. Historical paid prices are not reused.": {"zh-CN": "加入购物车时会重新校验当前价格与库存；不沿用历史成交价。", "es": "Los precios y el stock actuales se vuelven a comprobar al añadir al carrito. Los precios históricos no se reutilizan.", "fr": "Les prix et le stock actuels sont revérifiés lors de l’ajout au panier. Les prix historiques ne sont pas réutilisés."},
  "This SKU is no longer available.": {"zh-CN": "该 SKU 已不可订购。", "es": "Este SKU ya no está disponible.", "fr": "Ce SKU n’est plus disponible."},
  "This product is no longer available.": {"zh-CN": "该商品已不可订购。", "es": "Este producto ya no está disponible.", "fr": "Ce produit n’est plus disponible."},
  "This product is not authorised for your company.": {"zh-CN": "贵企业未获授权订购该商品。", "es": "Su empresa no está autorizada para este producto.", "fr": "Votre entreprise n’est pas autorisée pour ce produit."},
  "This SKU is temporarily frozen and cannot be ordered.": {"zh-CN": "该 SKU 暂时冻结，无法订购。", "es": "Este SKU está temporalmente bloqueado y no se puede pedir.", "fr": "Ce SKU est temporairement bloqué et ne peut pas être commandé."},
  "Not enough stock is available for the requested quantity.": {"zh-CN": "当前可售库存不足以满足所需数量。", "es": "No hay stock suficiente para la cantidad solicitada.", "fr": "Le stock disponible est insuffisant pour la quantité demandée."},
  "The quantity is below the minimum order quantity (MOQ {moq} PCS).": {"zh-CN": "数量低于最小起订量（MOQ {moq} PCS）。", "es": "La cantidad es inferior a la cantidad mínima de pedido (MOQ {moq} PCS).", "fr": "La quantité est inférieure à la quantité minimale de commande (MOQ {moq} PCS)."},
  "The current price is not available for this SKU. Please contact your sales representative.": {"zh-CN": "该 SKU 当前暂无可用价格，请联系业务员。", "es": "No hay precio actual disponible para este SKU. Contacte con su comercial.", "fr": "Aucun prix actuel n’est disponible pour ce SKU. Contactez votre commercial."},
  "This line cannot be ordered at the current price. Please contact your sales representative.": {"zh-CN": "该行按当前价格无法订购，请联系业务员。", "es": "Esta línea no se puede pedir al precio actual. Contacte con su comercial.", "fr": "Cette ligne ne peut pas être commandée au prix actuel. Contactez votre commercial."},
  "This line cannot be ordered right now.": {"zh-CN": "该行当前无法订购。", "es": "Esta línea no se puede pedir en este momento.", "fr": "Cette ligne ne peut pas être commandée pour le moment."},
  "Added to the shared cart ({count} lines). Review the cart and submit an order request when ready.": {"zh-CN": "已加入共享购物车（{count} 行）。请核对购物车，确认无误后提交订单申请。", "es": "Añadido al carrito compartido ({count} líneas). Revise el carrito y envíe la solicitud de pedido cuando esté listo.", "fr": "Ajouté au panier partagé ({count} lignes). Vérifiez le panier et envoyez la demande de commande lorsque vous êtes prêt."},
  "Some lines cannot be added at current prices or stock. Nothing was added; review the highlighted lines.": {"zh-CN": "部分行按当前价格或库存无法加入购物车，本次未写入任何行；请查看标注的行。", "es": "Algunas líneas no se pueden añadir con los precios o el stock actuales. No se añadió nada; revise las líneas marcadas.", "fr": "Certaines lignes ne peuvent pas être ajoutées aux prix ou au stock actuels. Rien n’a été ajouté ; vérifiez les lignes signalées."},
  "The cart changed in another session. The latest cart was loaded; review and add again.": {"zh-CN": "购物车已在其他会话中变更；已加载最新购物车，请核对后重新加入。", "es": "El carrito cambió en otra sesión. Se cargó el carrito más reciente; revíselo y vuelva a añadir.", "fr": "Le panier a changé dans une autre session. Le panier le plus récent a été chargé ; vérifiez et ajoutez à nouveau."},
  "Review cart": {"zh-CN": "查看购物车", "es": "Revisar carrito", "fr": "Vérifier le panier"},
  "Quick order could not be loaded.": {"zh-CN": "快速订货加载失败。", "es": "No se pudo cargar el pedido rápido.", "fr": "Impossible de charger la commande rapide."},
  "Loading quick order…": {"zh-CN": "正在加载快速订货…", "es": "Cargando pedido rápido…", "fr": "Chargement de la commande rapide…"},
  "Select at least one SKU to preview current prices.": {"zh-CN": "请至少选择一个 SKU 以核对当前价格。", "es": "Seleccione al menos un SKU para comprobar los precios actuales.", "fr": "Sélectionnez au moins un SKU pour vérifier les prix actuels."},
  "Quantity must be a whole number of at least {count}.": {"zh-CN": "数量必须为不小于 {count} 的整数。", "es": "La cantidad debe ser un número entero de al menos {count}.", "fr": "La quantité doit être un nombre entier d’au moins {count}."},
  "Preview could not be refreshed. Please retry.": {"zh-CN": "预览刷新失败，请重试。", "es": "No se pudo actualizar la vista previa. Inténtelo de nuevo.", "fr": "L’aperçu n’a pas pu être actualisé. Veuillez réessayer."},
  "Clear selection": {"zh-CN": "清空待订清单", "es": "Vaciar selección", "fr": "Vider la sélection"},
  "Quick order preview (sales)": {"zh-CN": "快速订货预览（销售）", "es": "Vista previa de pedido rápido (comercial)", "fr": "Aperçu de commande rapide (commercial)"},
  "Read-only preview for a current customer. Only the customer can add lines to the shared cart.": {"zh-CN": "当前客户的只读预览；仅客户本人可将行加入共享购物车。", "es": "Vista previa de solo lectura para un cliente actual. Solo el cliente puede añadir líneas al carrito compartido.", "fr": "Aperçu en lecture seule pour un client actuel. Seul le client peut ajouter des lignes au panier partagé."},
  "Customer company": {"zh-CN": "客户企业", "es": "Empresa cliente", "fr": "Entreprise cliente"},
  "Select a customer company": {"zh-CN": "请选择客户企业", "es": "Seleccione una empresa cliente", "fr": "Sélectionnez une entreprise cliente"},
  "No current customers to preview.": {"zh-CN": "暂无可预览的当前归属客户。", "es": "No hay clientes actuales para previsualizar.", "fr": "Aucun client actuel à prévisualiser."},
  "Read-only preview": {"zh-CN": "只读预览", "es": "Vista previa de solo lectura", "fr": "Aperçu en lecture seule"},
  "The customer adds these lines to the shared cart; current prices, MOQ, stock and brand authorisation are rechecked by the server.": {"zh-CN": "由客户本人将这些行加入共享购物车；服务端会重新校验当前价格、起订量、库存与品牌授权。", "es": "El cliente añade estas líneas al carrito compartido; el servidor vuelve a comprobar precios actuales, MOQ, stock y autorización de marca.", "fr": "Le client ajoute ces lignes au panier partagé ; le serveur revérifie les prix actuels, le MOQ, le stock et l’autorisation de marque."},
  // --- P32 quick order: labels used by QuickOrderView (task-28) ---
  "P32 · Quick order": {"zh-CN": "P32 · 快速订货", "es": "P32 · Pedido rápido", "fr": "P32 · Commande rapide"},
  "Quick order sources": {"zh-CN": "快速订货来源", "es": "Orígenes del pedido rápido", "fr": "Sources de la commande rapide"},
  "Reorder suggestions come from your latest confirmed order per SKU and are revalidated at current prices, MOQ, stock and brand authorisation. Last paid price is for reference only and is not reused.": {"zh-CN": "复购建议来自每个 SKU 最近一次已确认订单，并按当前价格、起订量、库存与品牌授权重新校验。上次成交价仅供参考，不会沿用。", "es": "Las sugerencias de recompra provienen de su último pedido confirmado por SKU y se revalidan con los precios, MOQ, stock y autorización de marca actuales. El último precio pagado es solo de referencia y no se reutiliza.", "fr": "Les suggestions de réachat proviennent de votre dernière commande confirmée par SKU et sont revérifiées avec les prix, MOQ, stock et autorisation de marque actuels. Le dernier prix payé est indicatif uniquement et n’est pas réutilisé."},
  "Only products that are published and authorised for your company are searchable. The MOQ is applied as the default quantity; current price and stock are shown after adding to the selection below.": {"zh-CN": "仅可搜索已发布且贵企业已获授权的商品；默认按起订量填入数量；加入下方待订清单后显示当前价格与库存。", "es": "Solo se pueden buscar productos publicados y autorizados para su empresa. El MOQ se aplica como cantidad predeterminada; el precio y el stock actuales se muestran al añadir a la selección de abajo.", "fr": "Seuls les produits publiés et autorisés pour votre entreprise sont recherchables. Le MOQ est appliqué comme quantité par défaut ; le prix et le stock actuels s’affichent après l’ajout à la sélection ci-dessous."},
  "Try another product code, name or colour. Only authorised published products are searchable.": {"zh-CN": "可尝试其他款号、名称或颜色；仅可搜索已授权且已发布的商品。", "es": "Pruebe con otro código de producto, nombre o color. Solo se pueden buscar productos publicados y autorizados.", "fr": "Essayez un autre code produit, nom ou couleur. Seuls les produits publiés et autorisés sont recherchables."},
  "The pasted list is parsed and priced by the server; malformed, unknown or duplicate rows are reported below and are not added.": {"zh-CN": "粘贴清单由服务端解析并按当前价核价；格式错误、未知或重复行会在下方提示且不会加入清单。", "es": "La lista pegada la analiza y valora el servidor; las filas mal formadas, desconocidas o duplicadas se indican abajo y no se añaden.", "fr": "La liste collée est analysée et chiffrée par le serveur ; les lignes mal formées, inconnues ou en double sont signalées ci-dessous et ne sont pas ajoutées."},
  "Use reorder history, SKU search or a pasted list to add lines. Current price, MOQ, stock, freeze and brand authorisation are always rechecked by the server.": {"zh-CN": "可通过历史复购、SKU 搜索或粘贴清单添加行；当前价格、起订量、库存、冻结与品牌授权始终由服务端重新校验。", "es": "Use el historial de recompras, la búsqueda de SKU o una lista pegada para añadir líneas. El servidor siempre revérifica el precio actual, el MOQ, el stock, el bloqueo y la autorización de marca.", "fr": "Utilisez l’historique de réachat, la recherche de SKU ou une liste collée pour ajouter des lignes. Le prix actuel, le MOQ, le stock, le gel et l’autorisation de marque sont toujours revérifiés par le serveur."},
  "Product / SKU": {"zh-CN": "商品 / SKU", "es": "Producto / SKU", "fr": "Produit / SKU"},
  "MOQ": {"zh-CN": "起订量", "es": "MOQ", "fr": "MOQ"},
  "Available": {"zh-CN": "可售", "es": "Disponible", "fr": "Disponible"},
  "Status": {"zh-CN": "状态", "es": "Estado", "fr": "Statut"},
  "Eligible": {"zh-CN": "可订", "es": "Elegible", "fr": "Éligible"},
  "Blocked": {"zh-CN": "受阻", "es": "Bloqueado", "fr": "Bloqué"},
  "(eligible lines only; blocked lines are excluded)": {"zh-CN": "（仅含可订行，受阻行不计入）", "es": "(solo líneas elegibles; las líneas bloqueadas se excluyen)", "fr": "(lignes éligibles uniquement ; les lignes bloquées sont exclues)"},
  "Read-only preview: only the customer can add these lines to the shared cart.": {"zh-CN": "只读预览：仅客户本人可将这些行加入共享购物车。", "es": "Vista previa de solo lectura: solo el cliente puede añadir estas líneas al carrito compartido.", "fr": "Aperçu en lecture seule : seul le client peut ajouter ces lignes au panier partagé."},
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

/** Format a basis-point rate (e.g. 500 → 5%, 125 → 1.25%) using the customer locale. */
export function customerPercent(locale: CustomerLocale, basisPoints: number | null | undefined): string {
  if (basisPoints === null || basisPoints === undefined || !Number.isFinite(basisPoints)) return 'N/A';
  const clamped = Math.max(0, Math.min(10000, basisPoints));
  return new Intl.NumberFormat(locale, {style: 'percent', maximumFractionDigits: 2}).format(clamped / 10000);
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

/**
 * Locale-aware cart line count: "1 line" / "2 lines" (English), "1 ligne" /
 * "2 lignes" (French), "1 línea" / "2 líneas" (Spanish), "1 行"/"2 行" (Chinese).
 * Zero uses the plural form, matching Intl.PluralRules for en/es/fr.
 */
export function customerLineCount(locale: CustomerLocale, count: number): string {
  const safe = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  return customerMessage(locale, safe === 1 ? '{count} line' : '{count} lines', { count: safe });
}

/**
 * Translate only explicitly recognized system messages; never translate user notes.
 * Known message keys, reservation/cancellation templates and order timeline labels
 * are localized; unknown free text is returned verbatim (English safety fallback).
 */
export function customerSystemNote(locale: CustomerLocale, english: string): string {
  if (!english) return '';
  if (locale === 'en') return english;
  const trimmed = english.trim();
  const reservation = /^Order confirmed\. Stock is reserved until (\d{4}-\d{2}-\d{2}T[\d:.]+Z)\.$/.exec(trimmed);
  if (reservation) return customerMessage(locale, 'Order confirmed. Stock is reserved until {date}.', {date: customerDate(locale, reservation[1], true)});
  const cancellation = /^The customer cancelled this pending request\. Reason: ([\s\S]*)$/.exec(trimmed);
  if (cancellation) return customerMessage(locale, 'The customer cancelled this pending request. Reason: {reason}', {reason: cancellation[1]});
  const eventType = orderEventTypeForEnglishLabel(trimmed);
  if (eventType) return customerEnumLabel(locale, 'orderEvent', eventType);
  const translated = customerText(locale, trimmed);
  return translated !== trimmed ? translated : english;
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

// ---------------------------------------------------------------------------
// P02.2 four-language closure helpers (task-15)
// ---------------------------------------------------------------------------

/** Read-only helpers used by i18n completeness / missing-key guards. */
export function listCustomerMessageKeys(): string[] {
  return Object.keys(messages);
}

export function hasCustomerMessage(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(messages, key);
}

export function customerMessageEntry(key: string, locale: Exclude<CustomerLocale, 'en'>): string | undefined {
  return messages[key]?.[locale];
}

export type CustomerEnumKind =
  | 'planStatus'
  | 'priceApproval'
  | 'acceptance'
  | 'reservation'
  | 'orderEvent'
  | 'paymentStatus'
  | 'paymentRecord'
  | 'refundKind'
  | 'logistics'
  | 'transport'
  | 'timelineNode'
  | 'afterSales'
  | 'issueType'
  | 'docType'
  | 'priceSource';

const CUSTOMER_ENUM_KEYS: Record<CustomerEnumKind, Record<string, string>> = {
  planStatus: {
    SUBMITTED: 'Plan status: submitted',
    ACCEPTED: 'Plan status: accepted',
    REJECTED: 'Plan status: returned',
    SUPERSEDED: 'Plan status: superseded',
    CONFIRMED: 'Plan status: confirmed',
  },
  priceApproval: {
    NOT_REQUIRED: 'Price approval: not required',
    PENDING: 'Price approval: pending',
    APPROVED: 'Price approval: approved',
    REJECTED: 'Price approval: declined',
    SUPERSEDED: 'Price approval: superseded',
  },
  acceptance: {
    ACCEPTED: 'Buyer decision: accepted',
    REJECTED: 'Buyer decision: declined',
  },
  reservation: {
    ACTIVE: 'Reservation: active',
    EXPIRED: 'Reservation: expired',
    RELEASED: 'Reservation: released',
  },
  orderEvent: {
    SUBMITTED: 'Order timeline: submitted',
    LINES_MODIFIED: 'Order timeline: quantities updated',
    CANCELLED: 'Order timeline: cancelled by customer',
    ADMIN_CANCELLED: 'Order timeline: cancelled by AOKING Direct',
    PLAN_SUBMITTED: 'Order timeline: plan submitted',
    PLAN_ACCEPTED: 'Order timeline: plan accepted',
    PLAN_REJECTED: 'Order timeline: plan returned',
    PRICE_APPROVED: 'Order timeline: price approved',
    PRICE_REJECTED: 'Order timeline: price declined',
    CONFIRMED: 'Order timeline: confirmed',
    RESERVATION_EXPIRED: 'Order timeline: reservation expired',
    RESERVATION_EXTENDED: 'Order timeline: reservation extended',
    RESERVATION_RELEASED: 'Order timeline: reservation released',
  },
  paymentStatus: {
    UNPAID: "Payment status: awaiting payment",
    PARTIALLY_PAID: "Payment status: partially paid",
    PAID: "Payment status: paid",
    SETTLED: "Payment status: paid in full",
    OVERPAID: "Payment status: overpayment recorded",
    REFUNDED: "Payment status: refunded",
    PROCESSING: "Payment status: processing",
  },
  paymentRecord: {
    ACTIVE: "Payment received",
    REVERSED: "Payment adjusted",
  },
  refundKind: {
    GOODS: "Goods refund",
    OVERPAYMENT: "Overpayment refund",
  },
  logistics: {
    PENDING: "Logistics status: pending",
    IN_TRANSIT: "Logistics status: in transit",
    DELIVERED: "Logistics status: delivered",
    EXCEPTION: "Logistics status: exception",
  },
  transport: {
    Express: "Transport: express",
    Air: "Transport: air",
    Sea: "Transport: sea",
    "Customer Pickup": "Transport: customer pickup",
    Other: "Transport: other",
  },
  timelineNode: {
    SUBMITTED: "Progress: order submitted",
    CONFIRMED: "Progress: order confirmed",
    PAID: "Progress: payment received",
    PAYMENT_RECEIVED: "Progress: payment received",
    PREPARING: "Progress: preparing shipment",
    READY: "Progress: preparing shipment",
    SHIPPED: "Progress: shipped",
    DISPATCHED: "Progress: shipped",
    DELIVERED: "Progress: delivered",
    COMPLETED: "Progress: completed",
    CANCELLED: "Progress: cancelled",
  },
  afterSales: {
    OPEN: "After-sales status: submitted",
    IN_REVIEW: "After-sales status: under review",
    LIABILITY_CONFIRMED: "After-sales status: processing",
    IN_PROGRESS: "After-sales status: processing",
    COMPLETED: "After-sales status: completed",
    REJECTED: "After-sales status: closed",
    CANCELLED: "After-sales status: cancelled",
  },
  issueType: {
    EXCHANGE: "Issue: exchange",
    RETURN: "Issue: return",
    SHORT_SHIPMENT_RESHIP: "Issue: short-shipment reship",
    WRONG_ITEM: "Issue: wrong item",
    DAMAGED: "Issue: damaged",
    OTHER: "Issue: other",
  },
  docType: {
    PI: "Proforma invoice",
    CI: "Commercial invoice",
    PL: "Packing list",
  },
  priceSource: {
    base_price: "Price source: base price",
    tier_discount: "Price source: tier discount",
    promotion: "Price source: promotion",
    tier_promotion: "Price source: tier and promotion",
    manual_override: "Price source: confirmed with sales",
    // Engine-internal aliases (normalized to the 011 snapshot vocabulary).
    base: "Price source: base price",
    tier: "Price source: tier discount",
    promotion_stacked: "Price source: tier and promotion",
    manual: "Price source: confirmed with sales",
  },
};

/**
 * Localize a customer-visible enum. Unknown values never fall back to the raw
 * code: callers may supply a context-specific fallback key (e.g. "Payment
 * status: updated"); otherwise customers see a neutral localized "Status
 * updated" label.
 */
export function customerEnumLabel(
  locale: CustomerLocale,
  kind: CustomerEnumKind,
  value: string | null | undefined,
  fallbackKey?: string
): string {
  const key = value ? CUSTOMER_ENUM_KEYS[kind][value] : undefined;
  const fallback = fallbackKey && hasCustomerMessage(fallbackKey) ? fallbackKey : 'Status updated';
  return customerText(locale, key ?? fallback);
}

/** English labels composed by the API's customer history projection (read-only mirror). */
const CUSTOMER_ORDER_EVENT_ENGLISH_LABELS: Record<string, string> = {
  SUBMITTED: 'Order submitted',
  LINES_MODIFIED: 'Quantities updated',
  CANCELLED: 'Order cancelled by customer',
  ADMIN_CANCELLED: 'Order cancelled by AOKING Direct',
  PLAN_SUBMITTED: 'Plan submitted for review',
  PLAN_ACCEPTED: 'Plan accepted by the buyer confirmer',
  PLAN_REJECTED: 'Plan returned to sales',
  PRICE_APPROVED: 'Price change approved',
  PRICE_REJECTED: 'Price change declined',
  CONFIRMED: 'Order confirmed and stock reserved',
  RESERVATION_EXPIRED: 'Reservation expired',
  RESERVATION_EXTENDED: 'Reservation deadline extended',
  RESERVATION_RELEASED: 'Reservation released and order cancelled',
};

function orderEventTypeForEnglishLabel(label: string): string | undefined {
  return Object.keys(CUSTOMER_ORDER_EVENT_ENGLISH_LABELS).find(
    key => CUSTOMER_ORDER_EVENT_ENGLISH_LABELS[key] === label
  );
}

/** Localized label for a customer order timeline event; unknown types are not shown raw. */
export function customerHistoryEventLabel(locale: CustomerLocale, eventType: string | null | undefined): string {
  return customerEnumLabel(locale, 'orderEvent', eventType);
}

function stripEventReasonLabel(reason: string, eventType?: string | null): string {
  const trimmed = reason.trim();
  const candidates = eventType && CUSTOMER_ORDER_EVENT_ENGLISH_LABELS[eventType]
    ? [CUSTOMER_ORDER_EVENT_ENGLISH_LABELS[eventType], ...Object.values(CUSTOMER_ORDER_EVENT_ENGLISH_LABELS)]
    : Object.values(CUSTOMER_ORDER_EVENT_ENGLISH_LABELS);
  for (const label of candidates) {
    if (trimmed === label) return '';
    if (trimmed.startsWith(`${label} — `)) return trimmed.slice(label.length + 3).trim();
    if (trimmed.startsWith(`${label} - `)) return trimmed.slice(label.length + 3).trim();
    if (trimmed.startsWith(`${label}: `)) return trimmed.slice(label.length + 2).trim();
  }
  return trimmed;
}

/**
 * Extra detail for a customer history event. The API composes
 * `"<English label> — <reason>"`; strip the English label and translate known
 * system reasons while preserving user-entered text verbatim.
 */
export function customerHistoryEventDetail(
  locale: CustomerLocale,
  eventType: string | null | undefined,
  reason: string | null | undefined
): string {
  const raw = (reason ?? '').trim();
  if (!raw) return '';
  const detail = stripEventReasonLabel(raw, eventType);
  if (!detail) return '';
  return customerSystemNote(locale, detail);
}

/** Legacy API note that mentions the internal development phase; mapped to safe business copy. */
export const LEGACY_REFERENCE_PRICE_NOTE =
  'Reference quote based on the current base wholesale price. Customer-tier and promotion pricing, confirmation and stock reservation are handled by sales in Phase 4B-05.';
export const BUSINESS_REFERENCE_PRICE_NOTE =
  'Reference quote based on the current base wholesale price. Final pricing and stock reservation are confirmed by sales.';

/**
 * Customer-facing price note. Legacy server notes that leak the internal phase
 * name are replaced by business copy in every locale (including English).
 */
export function customerPriceNote(locale: CustomerLocale, note: string | null | undefined): string {
  const raw = (note ?? '').trim();
  if (!raw) return '';
  if (raw === LEGACY_REFERENCE_PRICE_NOTE || /^Reference quote based on the current base wholesale price\./i.test(raw)) {
    return customerText(locale, BUSINESS_REFERENCE_PRICE_NOTE);
  }
  return customerSystemNote(locale, raw);
}
