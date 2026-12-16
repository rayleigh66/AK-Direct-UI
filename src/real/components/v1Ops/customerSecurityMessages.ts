/**
 * Customer-facing account-security / MFA copy (P09).
 *
 * English is the key and the safe fallback; zh-CN, es and fr are complete
 * translations. These keys are local to the ops surface so that the P09
 * implementation does not race with ui-ux's customerMessages.ts edits; the
 * list is reported to Lead/ui-ux for later consolidation.
 *
 * Keys are plain English sentences (same convention as customerMessages.ts),
 * with `{name}` placeholders resolved through the `params` argument.
 */

export type SecurityLocale = 'en' | 'zh-CN' | 'es' | 'fr';

type Translation = Record<Exclude<SecurityLocale, 'en'>, string>;

export const SECURITY_MESSAGES: Record<string, Translation> = {
  // --- Sign-in second factor -------------------------------------------------
  'Two-step verification': {
    'zh-CN': '两步验证',
    es: 'Verificación en dos pasos',
    fr: 'Vérification en deux étapes',
  },
  'Enter the 6-digit code from your authenticator app.': {
    'zh-CN': '请输入身份验证器应用中的 6 位验证码。',
    es: 'Introduzca el código de 6 dígitos de su aplicación de autenticación.',
    fr: 'Saisissez le code à 6 chiffres de votre application d’authentification.',
  },
  'Verification code': {
    'zh-CN': '验证码',
    es: 'Código de verificación',
    fr: 'Code de vérification',
  },
  'Use a recovery code': {
    'zh-CN': '使用恢复码',
    es: 'Usar un código de recuperación',
    fr: 'Utiliser un code de récupération',
  },
  'Use an authenticator code': {
    'zh-CN': '使用身份验证器验证码',
    es: 'Usar un código de autenticación',
    fr: 'Utiliser un code d’authentification',
  },
  'Recovery code': {
    'zh-CN': '恢复码',
    es: 'Código de recuperación',
    fr: 'Code de récupération',
  },
  'Recovery code format: XXXX-XXXX-XXXX-XXXX': {
    'zh-CN': '恢复码格式：XXXX-XXXX-XXXX-XXXX',
    es: 'Formato del código de recuperación: XXXX-XXXX-XXXX-XXXX',
    fr: 'Format du code de récupération : XXXX-XXXX-XXXX-XXXX',
  },
  Verify: {
    'zh-CN': '验证',
    es: 'Verificar',
    fr: 'Vérifier',
  },
  'Verifying…': {
    'zh-CN': '正在验证…',
    es: 'Verificando…',
    fr: 'Vérification…',
  },
  'Back to sign in': {
    'zh-CN': '返回登录',
    es: 'Volver a iniciar sesión',
    fr: 'Retour à la connexion',
  },
  'The verification code is incorrect or has expired. Please try again.': {
    'zh-CN': '验证码不正确或已过期，请重试。',
    es: 'El código de verificación es incorrecto o ha caducado. Inténtelo de nuevo.',
    fr: 'Le code de vérification est incorrect ou a expiré. Veuillez réessayer.',
  },
  'That recovery code is invalid or has already been used.': {
    'zh-CN': '恢复码无效或已被使用。',
    es: 'El código de recuperación no es válido o ya se ha utilizado.',
    fr: 'Le code de récupération est invalide ou a déjà été utilisé.',
  },
  'Too many attempts. Please wait a few minutes and try again.': {
    'zh-CN': '尝试次数过多，请等待几分钟后重试。',
    es: 'Demasiados intentos. Espere unos minutos e inténtelo de nuevo.',
    fr: 'Trop de tentatives. Patientez quelques minutes puis réessayez.',
  },
  'Your session has expired. Please sign in again.': {
    'zh-CN': '会话已过期，请重新登录。',
    es: 'Su sesión ha caducado. Inicie sesión de nuevo.',
    fr: 'Votre session a expiré. Veuillez vous reconnecter.',
  },
  'Two-step verification is required to continue.': {
    'zh-CN': '需要完成两步验证后才能继续。',
    es: 'Se requiere la verificación en dos pasos para continuar.',
    fr: 'La vérification en deux étapes est requise pour continuer.',
  },
  // --- Enrollment ------------------------------------------------------------
  'Set up two-step verification': {
    'zh-CN': '设置两步验证',
    es: 'Configurar la verificación en dos pasos',
    fr: 'Configurer la vérification en deux étapes',
  },
  'Internal accounts must use two-step verification. Set it up now to continue.': {
    'zh-CN': '内部账户必须使用两步验证，请立即完成设置后继续。',
    es: 'Las cuentas internas deben usar la verificación en dos pasos. Configúrela ahora para continuar.',
    fr: 'Les comptes internes doivent utiliser la vérification en deux étapes. Configurez-la maintenant pour continuer.',
  },
  'Open your authenticator app, then enter this key manually or copy the setup link. This key is shown only once; do not share it.': {
    'zh-CN': '请打开身份验证器应用，手动输入此密钥或复制设置链接。密钥仅显示一次，请勿分享。',
    es: 'Abra su aplicación de autenticación e introduzca esta clave manualmente o copie el enlace de configuración. La clave solo se muestra una vez; no la comparta.',
    fr: 'Ouvrez votre application d’authentification, puis saisissez cette clé manuellement ou copiez le lien de configuration. Cette clé n’est affichée qu’une seule fois ; ne la partagez pas.',
  },
  'Setup key': {
    'zh-CN': '设置密钥',
    es: 'Clave de configuración',
    fr: 'Clé de configuration',
  },
  'Copy key': {
    'zh-CN': '复制密钥',
    es: 'Copiar clave',
    fr: 'Copier la clé',
  },
  'Setup link': {
    'zh-CN': '设置链接',
    es: 'Enlace de configuración',
    fr: 'Lien de configuration',
  },
  'Copy link': {
    'zh-CN': '复制链接',
    es: 'Copiar enlace',
    fr: 'Copier le lien',
  },
  'Copied.': {
    'zh-CN': '已复制。',
    es: 'Copiado.',
    fr: 'Copié.',
  },
  'Enter the 6-digit code from your app to finish setup.': {
    'zh-CN': '请输入应用中的 6 位验证码以完成设置。',
    es: 'Introduzca el código de 6 dígitos de su aplicación para finalizar la configuración.',
    fr: 'Saisissez le code à 6 chiffres de votre application pour terminer la configuration.',
  },
  'Enable two-step verification': {
    'zh-CN': '启用两步验证',
    es: 'Activar la verificación en dos pasos',
    fr: 'Activer la vérification en deux étapes',
  },
  'Finishing setup…': {
    'zh-CN': '正在完成设置…',
    es: 'Finalizando la configuración…',
    fr: 'Finalisation de la configuration…',
  },
  'Setup could not be started. Please try again.': {
    'zh-CN': '无法开始设置，请重试。',
    es: 'No se pudo iniciar la configuración. Inténtelo de nuevo.',
    fr: 'Impossible de démarrer la configuration. Veuillez réessayer.',
  },
  'This setup has expired. Reload the page to start again.': {
    'zh-CN': '本次设置已过期，请刷新页面重新开始。',
    es: 'Esta configuración ha caducado. Recargue la página para empezar de nuevo.',
    fr: 'Cette configuration a expiré. Rechargez la page pour recommencer.',
  },
  'Setup key is missing. Please reload the page and try again.': {
    'zh-CN': '缺少设置密钥，请刷新页面后重试。',
    es: 'Falta la clave de configuración. Recargue la página e inténtelo de nuevo.',
    fr: 'La clé de configuration est manquante. Rechargez la page et réessayez.',
  },
  // --- Recovery codes --------------------------------------------------------
  'Save your recovery codes': {
    'zh-CN': '保存恢复码',
    es: 'Guarde sus códigos de recuperación',
    fr: 'Enregistrez vos codes de récupération',
  },
  'These recovery codes are shown only once. Each code can be used once. Store them offline; do not screenshot or share them.': {
    'zh-CN': '恢复码仅显示一次，每个恢复码只能使用一次。请离线妥善保存，不要截图或分享给他人。',
    es: 'Estos códigos de recuperación solo se muestran una vez. Cada código puede usarse una sola vez. Guárdelos sin conexión; no haga capturas de pantalla ni los comparta.',
    fr: 'Ces codes de récupération ne sont affichés qu’une seule fois. Chaque code ne peut être utilisé qu’une fois. Conservez-les hors ligne ; ne faites pas de capture d’écran et ne les partagez pas.',
  },
  'I have saved these codes': {
    'zh-CN': '我已保存这些恢复码',
    es: 'He guardado estos códigos',
    fr: 'J’ai enregistré ces codes',
  },
  Continue: {
    'zh-CN': '继续',
    es: 'Continuar',
    fr: 'Continuer',
  },
  'Copy codes': {
    'zh-CN': '复制恢复码',
    es: 'Copiar códigos',
    fr: 'Copier les codes',
  },
  'Download codes': {
    'zh-CN': '下载恢复码',
    es: 'Descargar códigos',
    fr: 'Télécharger les codes',
  },
  'If you lose access to your authenticator and your recovery codes, contact your administrator.': {
    'zh-CN': '如果无法使用身份验证器且恢复码已丢失，请联系管理员。',
    es: 'Si pierde el acceso a su aplicación de autenticación y a sus códigos de recuperación, contacte con su administrador.',
    fr: 'Si vous perdez l’accès à votre application d’authentification et à vos codes de récupération, contactez votre administrateur.',
  },
  // --- Account security panel ------------------------------------------------
  'Account security': {
    'zh-CN': '账户安全',
    es: 'Seguridad de la cuenta',
    fr: 'Sécurité du compte',
  },
  'Two-step verification is enabled.': {
    'zh-CN': '两步验证已启用。',
    es: 'La verificación en dos pasos está activada.',
    fr: 'La vérification en deux étapes est activée.',
  },
  'Two-step verification is not enabled.': {
    'zh-CN': '尚未启用两步验证。',
    es: 'La verificación en dos pasos no está activada.',
    fr: 'La vérification en deux étapes n’est pas activée.',
  },
  'We recommend enabling two-step verification to protect your account.': {
    'zh-CN': '建议启用两步验证以保护您的账户。',
    es: 'Recomendamos activar la verificación en dos pasos para proteger su cuenta.',
    fr: 'Nous recommandons d’activer la vérification en deux étapes pour protéger votre compte.',
  },
  'Two-step verification cannot be turned off for internal accounts. Contact your administrator if you lose access.': {
    'zh-CN': '内部账户不能关闭两步验证。如无法访问，请联系管理员。',
    es: 'La verificación en dos pasos no se puede desactivar en cuentas internas. Si pierde el acceso, contacte con su administrador.',
    fr: 'La vérification en deux étapes ne peut pas être désactivée pour les comptes internes. Contactez votre administrateur si vous perdez l’accès.',
  },
  Enable: {
    'zh-CN': '启用',
    es: 'Activar',
    fr: 'Activer',
  },
  Disable: {
    'zh-CN': '关闭',
    es: 'Desactivar',
    fr: 'Désactiver',
  },
  'Regenerate recovery codes': {
    'zh-CN': '重新生成恢复码',
    es: 'Regenerar códigos de recuperación',
    fr: 'Régénérer les codes de récupération',
  },
  'Recovery codes remaining: {count}': {
    'zh-CN': '剩余恢复码：{count} 个',
    es: 'Códigos de recuperación restantes: {count}',
    fr: 'Codes de récupération restants : {count}',
  },
  'Two-step verification is now enabled. Save your recovery codes.': {
    'zh-CN': '两步验证已启用，请保存恢复码。',
    es: 'La verificación en dos pasos está activada. Guarde sus códigos de recuperación.',
    fr: 'La vérification en deux étapes est maintenant activée. Enregistrez vos codes de récupération.',
  },
  'Two-step verification has been disabled.': {
    'zh-CN': '两步验证已关闭。',
    es: 'La verificación en dos pasos se ha desactivado.',
    fr: 'La vérification en deux étapes a été désactivée.',
  },
  'Recovery codes have been regenerated. Previous codes no longer work.': {
    'zh-CN': '恢复码已重新生成，旧恢复码已失效。',
    es: 'Los códigos de recuperación se han regenerado. Los anteriores ya no funcionan.',
    fr: 'Les codes de récupération ont été régénérés. Les anciens codes ne fonctionnent plus.',
  },
  'Confirm with your current password and verification code.': {
    'zh-CN': '请使用当前密码和验证码确认。',
    es: 'Confirme con su contraseña actual y su código de verificación.',
    fr: 'Confirmez avec votre mot de passe actuel et votre code de vérification.',
  },
  'Confirm with your current password.': {
    'zh-CN': '请使用当前密码确认。',
    es: 'Confirme con su contraseña actual.',
    fr: 'Confirmez avec votre mot de passe actuel.',
  },
  'To disable two-step verification, your password must be at least 15 characters. Update your password first.': {
    'zh-CN': '关闭两步验证前，密码必须至少 15 位，请先修改密码。',
    es: 'Para desactivar la verificación en dos pasos, su contraseña debe tener al menos 15 caracteres. Cambie primero su contraseña.',
    fr: 'Pour désactiver la vérification en deux étapes, votre mot de passe doit comporter au moins 15 caractères. Modifiez d’abord votre mot de passe.',
  },
  'Two-step verification is enabled. New passwords must be at least 12 characters.': {
    'zh-CN': '已启用两步验证：新密码至少 12 个字符。',
    es: 'La verificación en dos pasos está activada. Las nuevas contraseñas deben tener al menos 12 caracteres.',
    fr: 'La vérification en deux étapes est activée. Les nouveaux mots de passe doivent comporter au moins 12 caractères.',
  },
  'Two-step verification is not enabled. New passwords must be at least 15 characters.': {
    'zh-CN': '未启用两步验证：新密码至少 15 个字符。',
    es: 'La verificación en dos pasos no está activada. Las nuevas contraseñas deben tener al menos 15 caracteres.',
    fr: 'La vérification en deux étapes n’est pas activée. Les nouveaux mots de passe doivent comporter au moins 15 caractères.',
  },
  'At least 15 characters with a letter and a number.': {
    'zh-CN': '至少 15 个字符，包含字母及数字。',
    es: 'Al menos 15 caracteres, con una letra y un número.',
    fr: 'Au moins 15 caractères, dont une lettre et un chiffre.',
  },
  'Use at least 3 character types (letters, numbers, symbols) and avoid common words or your username.': {
    'zh-CN': '请使用至少 3 类字符（字母、数字、符号），并避免常见词或用户名。',
    es: 'Use al menos 3 tipos de caracteres (letras, números, símbolos) y evite palabras comunes o su nombre de usuario.',
    fr: 'Utilisez au moins 3 types de caractères (lettres, chiffres, symboles) et évitez les mots courants ou votre nom d’utilisateur.',
  },
  'New passwords do not match.': {
    'zh-CN': '两次新密码不一致。',
    es: 'Las nuevas contraseñas no coinciden.',
    fr: 'Les nouveaux mots de passe ne correspondent pas.',
  },
  'Password updated.': {
    'zh-CN': '密码已更新。',
    es: 'Contraseña actualizada.',
    fr: 'Mot de passe mis à jour.',
  },
  'Password change failed.': {
    'zh-CN': '密码修改失败。',
    es: 'No se pudo cambiar la contraseña.',
    fr: 'Échec de la modification du mot de passe.',
  },
  'At least 12 characters with a letter and a number.': {
    'zh-CN': '至少12个字符，包含字母及数字。',
    es: 'Al menos 12 caracteres, con una letra y un número.',
    fr: 'Au moins 12 caractères, dont une lettre et un chiffre.',
  },
  'Active sessions': {
    'zh-CN': '活动会话',
    es: 'Sesiones activas',
    fr: 'Sessions actives',
  },
  'This device': {
    'zh-CN': '当前设备',
    es: 'Este dispositivo',
    fr: 'Cet appareil',
  },
  Revoke: {
    'zh-CN': '撤销',
    es: 'Revocar',
    fr: 'Révoquer',
  },
  'Revoking…': {
    'zh-CN': '正在撤销…',
    es: 'Revocando…',
    fr: 'Révocation…',
  },
  'Revoke other sessions': {
    'zh-CN': '撤销其他会话',
    es: 'Revocar las demás sesiones',
    fr: 'Révoquer les autres sessions',
  },
  'No other active sessions.': {
    'zh-CN': '没有其他活动会话。',
    es: 'No hay otras sesiones activas.',
    fr: 'Aucune autre session active.',
  },
  'Session revoked.': {
    'zh-CN': '会话已撤销。',
    es: 'Sesión revocada.',
    fr: 'Session révoquée.',
  },
  'Session could not be revoked. Please retry.': {
    'zh-CN': '会话撤销失败，请重试。',
    es: 'No se pudo revocar la sesión. Inténtelo de nuevo.',
    fr: 'Impossible de révoquer la session. Veuillez réessayer.',
  },
  'Sessions could not be loaded.': {
    'zh-CN': '无法加载会话列表。',
    es: 'No se pudieron cargar las sesiones.',
    fr: 'Impossible de charger les sessions.',
  },
  'Signed in': {
    'zh-CN': '登录时间',
    es: 'Inicio de sesión',
    fr: 'Connexion',
  },
  'Last active': {
    'zh-CN': '最近活动',
    es: 'Última actividad',
    fr: 'Dernière activité',
  },
  Expires: {
    'zh-CN': '到期',
    es: 'Caduca',
    fr: 'Expire',
  },
  'Revoke this session? You will be signed out on this device.': {
    'zh-CN': '撤销此会话？该设备将被登出。',
    es: '¿Revocar esta sesión? Se cerrará la sesión en este dispositivo.',
    fr: 'Révoquer cette session ? Vous serez déconnecté sur cet appareil.',
  },
  'The request failed. Please retry.': {
    'zh-CN': '请求失败，请重试。',
    es: 'La solicitud ha fallado. Inténtelo de nuevo.',
    fr: 'La requête a échoué. Veuillez réessayer.',
  },
  'Two-step verification could not be updated. Please retry.': {
    'zh-CN': '两步验证设置更新失败，请重试。',
    es: 'No se pudo actualizar la verificación en dos pasos. Inténtelo de nuevo.',
    fr: 'Impossible de mettre à jour la vérification en deux étapes. Veuillez réessayer.',
  },
  'Recovery codes could not be regenerated. Please retry.': {
    'zh-CN': '恢复码重新生成失败，请重试。',
    es: 'No se pudieron regenerar los códigos de recuperación. Inténtelo de nuevo.',
    fr: 'Impossible de régénérer les codes de récupération. Veuillez réessayer.',
  },
  'Your password is incorrect.': {
    'zh-CN': '当前密码不正确。',
    es: 'Su contraseña es incorrecta.',
    fr: 'Votre mot de passe est incorrect.',
  },
  'The verification code is invalid.': {
    'zh-CN': '验证码无效。',
    es: 'El código de verificación no es válido.',
    fr: 'Le code de vérification est invalide.',
  },
  'The password is too weak. Check the password requirements.': {
    'zh-CN': '密码强度不足，请查看密码要求。',
    es: 'La contraseña es demasiado débil. Revise los requisitos de contraseña.',
    fr: 'Le mot de passe est trop faible. Vérifiez les exigences de mot de passe.',
  },
  'Two-step verification is not enabled on this account.': {
    'zh-CN': '此账户未启用两步验证。',
    es: 'La verificación en dos pasos no está activada en esta cuenta.',
    fr: 'La vérification en deux étapes n’est pas activée sur ce compte.',
  },
  'Close': {
    'zh-CN': '关闭',
    es: 'Cerrar',
    fr: 'Fermer',
  },
  // --- Sign-in / enrollment validation and helpers ---------------------------
  'Enter the 6-digit verification code.': {
    'zh-CN': '请输入 6 位验证码。',
    es: 'Introduzca el código de verificación de 6 dígitos.',
    fr: 'Saisissez le code de vérification à 6 chiffres.',
  },
  'Enter a recovery code.': {
    'zh-CN': '请输入恢复码。',
    es: 'Introduzca un código de recuperación.',
    fr: 'Saisissez un code de récupération.',
  },
  'Preparing setup…': {
    'zh-CN': '正在准备绑定…',
    es: 'Preparando la configuración…',
    fr: 'Préparation de la configuration…',
  },
  'Expires at': {
    'zh-CN': '有效期至',
    es: 'Caduca a las',
    fr: 'Expire à',
  },
  'Try again': {
    'zh-CN': '重试',
    es: 'Intentar de nuevo',
    fr: 'Réessayer',
  },
  Print: {
    'zh-CN': '打印',
    es: 'Imprimir',
    fr: 'Imprimer',
  },
  'You will not be able to view them again after continuing.': {
    'zh-CN': '继续后将无法再次查看这些恢复码。',
    es: 'No podrá volver a verlos después de continuar.',
    fr: 'Vous ne pourrez plus les consulter après avoir continué.',
  },
  'Download is not available in this browser. Copy the codes instead.': {
    'zh-CN': '当前浏览器不支持下载，请改为复制。',
    es: 'La descarga no está disponible en este navegador. Copie los códigos.',
    fr: 'Le téléchargement n’est pas disponible dans ce navigateur. Copiez les codes.',
  },
  'Download failed. Copy the codes instead.': {
    'zh-CN': '下载失败，请改为复制。',
    es: 'La descarga ha fallado. Copie los códigos.',
    fr: 'Le téléchargement a échoué. Copiez les codes.',
  },
  'Two-step verification is already enabled on this account.': {
    'zh-CN': '此账户已启用两步验证。',
    es: 'La verificación en dos pasos ya está activada en esta cuenta.',
    fr: 'La vérification en deux étapes est déjà activée sur ce compte.',
  },
  'The verification failed. Please try again.': {
    'zh-CN': '验证失败，请重试。',
    es: 'La verificación ha fallado. Inténtelo de nuevo.',
    fr: 'La vérification a échoué. Veuillez réessayer.',
  },
  'Password must be at least 12 characters.': {
    'zh-CN': '密码至少需要 12 个字符。',
    es: 'La contraseña debe tener al menos 12 caracteres.',
    fr: 'Le mot de passe doit contenir au moins 12 caractères.',
  },
  'Password must be at least 15 characters.': {
    'zh-CN': '未启用两步验证时，密码至少需要 15 个字符。',
    es: 'Sin la verificación en dos pasos activada, la contraseña debe tener al menos 15 caracteres.',
    fr: 'Sans la vérification en deux étapes activée, le mot de passe doit contenir au moins 15 caractères.',
  },
  'Password is not strong enough.': {
    'zh-CN': '密码强度不足。',
    es: 'La contraseña no es lo bastante segura.',
    fr: 'Le mot de passe n’est pas assez robuste.',
  },
  'Current password is incorrect.': {
    'zh-CN': '当前密码错误。',
    es: 'La contraseña actual es incorrecta.',
    fr: 'Le mot de passe actuel est incorrect.',
  },
  'Invalid username or password.': {
    'zh-CN': '用户名或密码错误。',
    es: 'Usuario o contraseña incorrectos.',
    fr: 'Identifiant ou mot de passe incorrect.',
  },
  'Too many failed sign-in attempts. Try again later.': {
    'zh-CN': '登录失败次数过多，请稍后重试。',
    es: 'Demasiados intentos fallidos. Inténtelo más tarde.',
    fr: 'Trop de tentatives de connexion échouées. Réessayez plus tard.',
  },
  'Two-step verification is not set up yet. Reload the page to start again.': {
    'zh-CN': '尚未完成两步验证绑定，请刷新页面重新开始。',
    es: 'La verificación en dos pasos aún no está configurada. Recargue la página para empezar de nuevo.',
    fr: 'La vérification en deux étapes n’est pas encore configurée. Rechargez la page pour recommencer.',
  },
  // --- Remaining account-security labels -------------------------------------
  '2FA enabled': {
    'zh-CN': '已启用两步验证',
    es: 'Verificación en dos pasos activada',
    fr: 'Vérification en deux étapes activée',
  },
  '2FA not enabled': {
    'zh-CN': '未启用两步验证',
    es: 'Verificación en dos pasos no activada',
    fr: 'Vérification en deux étapes non activée',
  },
  'All other devices signed in to your account will be signed out immediately. This device stays signed in.': {
    'zh-CN': '其他已登录您账户的设备将立即退出登录，当前设备保持登录。',
    es: 'Todos los demás dispositivos conectados a su cuenta se cerrarán de inmediato. Este dispositivo seguirá conectado.',
    fr: 'Tous les autres appareils connectés à votre compte seront immédiatement déconnectés. Cet appareil reste connecté.',
  },
  'Authenticator code': {
    'zh-CN': '身份验证器验证码',
    es: 'Código de autenticación',
    fr: 'Code d’authentification',
  },
  Cancel: {
    'zh-CN': '取消',
    es: 'Cancelar',
    fr: 'Annuler',
  },
  'Confirm with your current password and verification code. Previous recovery codes will stop working immediately.': {
    'zh-CN': '请使用当前密码和验证码确认。旧恢复码将立即失效。',
    es: 'Confirme con su contraseña actual y su código de verificación. Los códigos de recuperación anteriores dejarán de funcionar de inmediato.',
    fr: 'Confirmez avec votre mot de passe actuel et votre code de vérification. Les anciens codes de récupération cesseront immédiatement de fonctionner.',
  },
  'Confirm with your current password and verification code. To disable two-step verification, your password must be at least 15 characters.': {
    'zh-CN': '请使用当前密码和验证码确认。关闭两步验证前，密码必须至少 15 位。',
    es: 'Confirme con su contraseña actual y su código de verificación. Para desactivar la verificación en dos pasos, su contraseña debe tener al menos 15 caracteres.',
    fr: 'Confirmez avec votre mot de passe actuel et votre code de vérification. Pour désactiver la vérification en deux étapes, votre mot de passe doit comporter au moins 15 caractères.',
  },
  'Current password': {
    'zh-CN': '当前密码',
    es: 'Contraseña actual',
    fr: 'Mot de passe actuel',
  },
  Device: {
    'zh-CN': '设备',
    es: 'Dispositivo',
    fr: 'Appareil',
  },
  'Disable two-step verification': {
    'zh-CN': '关闭两步验证',
    es: 'Desactivar la verificación en dos pasos',
    fr: 'Désactiver la vérification en deux étapes',
  },
  'Loading…': {
    'zh-CN': '加载中…',
    es: 'Cargando…',
    fr: 'Chargement…',
  },
  Refresh: {
    'zh-CN': '刷新',
    es: 'Actualizar',
    fr: 'Actualiser',
  },
  'Revoke session': {
    'zh-CN': '撤销会话',
    es: 'Revocar sesión',
    fr: 'Révoquer la session',
  },
  'Saving…': {
    'zh-CN': '保存中…',
    es: 'Guardando…',
    fr: 'Enregistrement…',
  },
  'Second factor method': {
    'zh-CN': '第二因素方式',
    es: 'Método de segundo factor',
    fr: 'Méthode du second facteur',
  },
  'Sessions listed here are signed in to your account. Revoking a session signs that device out immediately.': {
    'zh-CN': '以下为已登录您账户的会话。撤销后该设备会立即退出登录。',
    es: 'Las sesiones que se muestran aquí están conectadas a su cuenta. Revocar una sesión cierra la sesión en ese dispositivo de inmediato.',
    fr: 'Les sessions listées ici sont connectées à votre compte. Révoquer une session déconnecte immédiatement cet appareil.',
  },
  'The device will be signed out immediately and must sign in again.': {
    'zh-CN': '该设备将立即退出登录，需要重新登录。',
    es: 'El dispositivo se cerrará de inmediato y tendrá que iniciar sesión de nuevo.',
    fr: 'L’appareil sera immédiatement déconnecté et devra se reconnecter.',
  },
  'Use recovery code': {
    'zh-CN': '使用恢复码',
    es: 'Usar código de recuperación',
    fr: 'Utiliser un code de récupération',
  },
  'Enter one of your saved recovery codes. Each code can be used once.': {
    'zh-CN': '请输入已保存的恢复码，每个恢复码只能使用一次。',
    es: 'Introduzca uno de sus códigos de recuperación guardados. Cada código solo puede usarse una vez.',
    fr: 'Saisissez l’un de vos codes de récupération enregistrés. Chaque code ne peut être utilisé qu’une fois.',
  },
  // --- Customer notifications (P16) -----------------------------------------
  Notifications: {
    'zh-CN': '通知',
    es: 'Notificaciones',
    fr: 'Notifications',
  },
  'Notifications could not be loaded.': {
    'zh-CN': '无法加载通知。',
    es: 'No se pudieron cargar las notificaciones.',
    fr: 'Impossible de charger les notifications.',
  },
  'Mark all read': {
    'zh-CN': '全部标为已读',
    es: 'Marcar todo como leído',
    fr: 'Tout marquer comme lu',
  },
  'Mark read': {
    'zh-CN': '标为已读',
    es: 'Marcar como leído',
    fr: 'Marquer comme lu',
  },
  'No notifications yet. Order and payment updates will appear here.': {
    'zh-CN': '暂无通知。订单与付款动态会显示在这里。',
    es: 'Aún no hay notificaciones. Las novedades de pedidos y pagos aparecerán aquí.',
    fr: 'Aucune notification pour le moment. Les mises à jour de commandes et de paiements apparaîtront ici.',
  },
  'No notifications yet': {
    'zh-CN': '暂无通知',
    es: 'Aún no hay notificaciones',
    fr: 'Aucune notification pour le moment',
  },
  'No unread notifications': {
    'zh-CN': '暂无未读通知',
    es: 'No hay notificaciones sin leer',
    fr: 'Aucune notification non lue',
  },
  'Unread only': {
    'zh-CN': '只看未读',
    es: 'Solo no leídas',
    fr: 'Non lues uniquement',
  },
  Unread: {
    'zh-CN': '未读',
    es: 'Sin leer',
    fr: 'Non lue',
  },
  Read: {
    'zh-CN': '已读',
    es: 'Leída',
    fr: 'Lue',
  },
  'Load more': {
    'zh-CN': '加载更多',
    es: 'Cargar más',
    fr: 'Charger plus',
  },
  'Loading notifications…': {
    'zh-CN': '正在加载通知…',
    es: 'Cargando notificaciones…',
    fr: 'Chargement des notifications…',
  },
  'View all notifications': {
    'zh-CN': '查看全部通知',
    es: 'Ver todas las notificaciones',
    fr: 'Voir toutes les notifications',
  },
  'This notification is no longer available.': {
    'zh-CN': '该通知已不可查看。',
    es: 'Esta notificación ya no está disponible.',
    fr: 'Cette notification n’est plus disponible.',
  },
  'Open related page': {
    'zh-CN': '打开关联页面',
    es: 'Abrir página relacionada',
    fr: 'Ouvrir la page associée',
  },
  'Open order': {
    'zh-CN': '打开订单',
    es: 'Abrir pedido',
    fr: 'Ouvrir la commande',
  },
  Open: {
    'zh-CN': '查看',
    es: 'Abrir',
    fr: 'Ouvrir',
  },
  Retry: {
    'zh-CN': '重试',
    es: 'Reintentar',
    fr: 'Réessayer',
  },
  'Showing the newest notifications first.': {
    'zh-CN': '按时间倒序显示最新通知。',
    es: 'Mostrando primero las notificaciones más recientes.',
    fr: 'Affichage des notifications les plus récentes en premier.',
  },
};

/** Backend rule: 12 characters with verified 2FA, 15 without. */
export function customerPasswordMinLength(hasVerifiedMfa: boolean): number {
  return hasVerifiedMfa ? 12 : 15;
}

export function securityText(
  locale: SecurityLocale,
  key: string,
  params?: Record<string, string | number>
): string {
  const entry = SECURITY_MESSAGES[key];
  let text = locale === 'en' ? key : entry?.[locale] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
