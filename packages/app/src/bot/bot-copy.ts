import { resolveSupportedLocale, type AppLanguage, type SupportedLocale } from "@/i18n/locales";
import { BOT_NAME_MAX_LENGTH } from "./bot-name";

/**
 * The Bot talks in its own first-use lines, so they live here instead of in the i18n resources.
 * Vietnamese is not an app locale yet; the Bot still greets a Vietnamese system in Vietnamese.
 */
export type BotLocale = SupportedLocale | "vi";

export interface BotCopy {
  title: string;
  greeting: string;
  introduction: string;
  askName: string;
  acknowledgeName: (name: string) => string;
  askIcon: () => string;
  iconPlaceholder: string;
  iconInvalid: string;
  skipIcon: string;
  skippedIcon: string;
  settingsTitle: string;
  nameLabel: string;
  iconLabel: string;
  nameEmpty: string;
  nameTooLong: string;
  nameInvalid: string;
  namePlaceholder: string;
  messagePlaceholder: string;
  send: string;
  noHostTitle: string;
  noHostBody: string;
  addHost: string;
  offlineTitle: (host: string) => string;
  offlineBody: string;
  retry: string;
  noProviderBody: string;
  startFailed: (message: string) => string;
  starting: string;
  /** Shown after `/clear`: the conversation is gone, the memory is not. */
  cleared: string;
  /** The "Needs you" list at the top of the Bot screen. */
  needsYou: {
    title: string;
    untitled: string;
    reasonPermission: string;
    reasonError: string;
    reasonFinished: string;
    showAll: (count: number) => string;
    showLess: string;
    expand: string;
    collapse: string;
  };
  /** The "Working" list: workers the Bot started, under "Needs you". */
  working: {
    title: string;
    untitled: string;
    statusWaiting: string;
    statusRunning: string;
    statusDone: string;
    statusError: string;
    showAll: (count: number) => string;
    showLess: string;
    expand: string;
    collapse: string;
  };
  /** The "Autonomy" area: projects the user lets the Bot handle without a prompt per step. */
  autonomy: {
    title: string;
    intro: string;
    grant: string;
    revoke: string;
    revoking: string;
    since: (date: string) => string;
    expires: (date: string | null) => string;
    dialogTitle: string;
    dialogIntro: string;
    projectLabel: string;
    noProjects: string;
    durationLabel: string;
    durationWeek: string;
    durationDay: string;
    durationNever: string;
    allowedTitle: string;
    allowed: string[];
    excludedTitle: string;
    excluded: string[];
    confirm: string;
    cancel: string;
    failed: (message: string) => string;
  };
}

const MAX = BOT_NAME_MAX_LENGTH;

const en: BotCopy = {
  title: "Bot",
  greeting: "Hi, I'm your personal assistant.",
  introduction: "I live here, outside any project, so you can ask me things whenever you like.",
  askName: "What would you like to call me?",
  acknowledgeName: (name) => `${name} it is. Nice to meet you! What can I help you with?`,
  askIcon: () =>
    "Nice to meet you! Pick an emoji for me, like ☕ for Cafe. Or skip and I'll use the first letter of my name.",
  iconPlaceholder: "Pick an emoji",
  iconInvalid: "Please use a single emoji.",
  skipIcon: "Skip",
  skippedIcon: "Skip",
  settingsTitle: "Bot",
  nameLabel: "Name",
  iconLabel: "Icon (emoji)",
  nameEmpty: "Type a name for me first.",
  nameTooLong: `Keep it to ${MAX} characters or fewer.`,
  nameInvalid: "That name has characters I can't use. Try letters, numbers or emoji.",
  namePlaceholder: "Give me a name",
  messagePlaceholder: "Message your assistant",
  send: "Send",
  noHostTitle: "No host connected",
  noHostBody: "I can chat once a host is connected. Add one and come back; my name is saved.",
  addHost: "Add host",
  offlineTitle: (host) => `${host} is offline`,
  offlineBody: "I need a connected host to answer. Reconnect it, then send your message again.",
  retry: "Try again",
  noProviderBody:
    "No agent provider is ready on this host. Set one up in Settings, then try again.",
  startFailed: (message) => `I couldn't start: ${message}`,
  starting: "Getting ready…",
  cleared: "Conversation cleared. I still remember everything you've told me.",
  needsYou: {
    title: "Needs you",
    untitled: "Untitled agent",
    reasonPermission: "Waiting for permission",
    reasonError: "Error",
    reasonFinished: "Done",
    showAll: (count) => `Show all (${count})`,
    showLess: "Show less",
    expand: "Show the list",
    collapse: "Hide the list",
  },
  working: {
    title: "Working",
    untitled: "Untitled worker",
    statusWaiting: "Waiting for you",
    statusRunning: "Running",
    statusDone: "Done",
    statusError: "Error",
    showAll: (count) => `Show all (${count})`,
    showLess: "Show less",
    expand: "Show the list",
    collapse: "Hide the list",
  },
  autonomy: {
    title: "Autonomy",
    intro:
      "The Bot asks before it acts. Grant a project to let it handle that project without a prompt for each step.",
    grant: "Grant autonomy",
    revoke: "Revoke",
    revoking: "Revoking…",
    since: (date) => `since ${date}`,
    expires: (date) => (date ? `until ${date}` : "until revoked"),
    dialogTitle: "Grant autonomy",
    dialogIntro:
      "Only you can do this. The Bot cannot grant it to itself, and you can revoke it at any time.",
    projectLabel: "Project",
    noProjects: "No git project found on a connected host.",
    durationLabel: "How long",
    durationWeek: "7 days",
    durationDay: "24 hours",
    durationNever: "Until I revoke it",
    allowedTitle: "Without asking, in this project on this host",
    allowed: [
      "Create worktree workspaces",
      "Start its own workers",
      "Send prompts to its own workers",
      "Approve its workers' edits inside their worktree, git add and commit, tests, lint and build",
    ],
    excludedTitle: "Still asks",
    excluded: [
      "Push, deploy, delete, spending money",
      "Any other command a worker asks for",
      "Anything outside this project, on another host, or on an agent the Bot did not create",
    ],
    confirm: "Grant",
    cancel: "Cancel",
    failed: (message) => `Could not change autonomy: ${message}`,
  },
};

const vi: BotCopy = {
  title: "Bot",
  greeting: "Chào bạn, mình là trợ lý cá nhân của bạn.",
  introduction: "Mình ở ngay đây, không thuộc dự án nào, nên bạn có thể hỏi mình bất cứ lúc nào.",
  askName: "Bạn muốn đặt tên cho mình là gì?",
  acknowledgeName: (name) =>
    `Vậy mình là ${name} nhé. Rất vui được gặp bạn! Mình giúp gì được cho bạn?`,
  askIcon: () =>
    "Rất vui được gặp bạn! Bạn chọn cho mình một emoji nhé, ví dụ ☕ cho Cafe. Hoặc bỏ qua, mình sẽ dùng chữ cái đầu của tên.",
  iconPlaceholder: "Chọn một emoji",
  iconInvalid: "Bạn chỉ nhập một emoji thôi nhé.",
  skipIcon: "Bỏ qua",
  skippedIcon: "Bỏ qua",
  settingsTitle: "Bot",
  nameLabel: "Tên",
  iconLabel: "Biểu tượng (emoji)",
  nameEmpty: "Bạn nhập tên cho mình trước nhé.",
  nameTooLong: `Tên tối đa ${MAX} ký tự thôi nhé.`,
  nameInvalid: "Tên này có ký tự mình không dùng được. Bạn thử chữ, số hoặc emoji nhé.",
  namePlaceholder: "Đặt tên cho mình",
  messagePlaceholder: "Nhắn cho trợ lý của bạn",
  send: "Gửi",
  noHostTitle: "Chưa kết nối máy chủ",
  noHostBody:
    "Mình cần một máy chủ đã kết nối để trò chuyện. Hãy thêm máy chủ rồi quay lại, tên của mình vẫn được lưu.",
  addHost: "Thêm máy chủ",
  offlineTitle: (host) => `${host} đang ngoại tuyến`,
  offlineBody: "Mình cần máy chủ đã kết nối để trả lời. Hãy kết nối lại rồi gửi tin nhắn lần nữa.",
  retry: "Thử lại",
  noProviderBody:
    "Máy chủ này chưa có nhà cung cấp agent nào sẵn sàng. Hãy thiết lập trong Cài đặt rồi thử lại.",
  startFailed: (message) => `Mình chưa khởi động được: ${message}`,
  starting: "Đang chuẩn bị…",
  cleared: "Đã xóa cuộc trò chuyện. Mình vẫn nhớ những gì bạn đã kể.",
  needsYou: {
    title: "Cần anh",
    untitled: "Agent chưa đặt tên",
    reasonPermission: "Chờ cấp quyền",
    reasonError: "Lỗi",
    reasonFinished: "Đã xong",
    showAll: (count) => `Xem tất cả (${count})`,
    showLess: "Thu gọn",
    expand: "Mở danh sách",
    collapse: "Ẩn danh sách",
  },
  working: {
    title: "Đang làm",
    untitled: "Worker chưa đặt tên",
    statusWaiting: "Chờ anh",
    statusRunning: "Đang chạy",
    statusDone: "Đã xong",
    statusError: "Lỗi",
    showAll: (count) => `Xem tất cả (${count})`,
    showLess: "Thu gọn",
    expand: "Mở danh sách",
    collapse: "Ẩn danh sách",
  },
  autonomy: {
    title: "Tự kiểm",
    intro:
      "Bot luôn hỏi trước khi làm. Cấp quyền cho một dự án để Bot tự xử lý dự án đó, không hỏi từng bước.",
    grant: "Cấp quyền tự kiểm",
    revoke: "Thu hồi",
    revoking: "Đang thu hồi…",
    since: (date) => `từ ${date}`,
    expires: (date) => (date ? `đến ${date}` : "đến khi thu hồi"),
    dialogTitle: "Cấp quyền tự kiểm",
    dialogIntro:
      "Chỉ anh mới cấp được. Bot không tự cấp cho mình, và anh thu hồi được bất cứ lúc nào.",
    projectLabel: "Dự án",
    noProjects: "Không có dự án git nào trên host đang kết nối.",
    durationLabel: "Trong bao lâu",
    durationWeek: "7 ngày",
    durationDay: "24 giờ",
    durationNever: "Đến khi anh thu hồi",
    allowedTitle: "Không hỏi, trong dự án này trên host này",
    allowed: [
      "Tạo workspace worktree",
      "Tạo worker của chính Bot",
      "Gửi prompt cho worker của chính Bot",
      "Duyệt việc worker sửa file trong worktree của nó, git add và commit, chạy test, lint, build",
    ],
    excludedTitle: "Vẫn hỏi",
    excluded: [
      "Push, deploy, xoá, tiêu tiền",
      "Mọi lệnh khác mà worker xin",
      "Mọi thứ ngoài dự án này, trên host khác, hoặc trên agent Bot không tạo",
    ],
    confirm: "Cấp quyền",
    cancel: "Huỷ",
    failed: (message) => `Không đổi được quyền tự kiểm: ${message}`,
  },
};

const es: BotCopy = {
  ...en,
  greeting: "¡Hola! Soy tu asistente personal.",
  introduction: "Vivo aquí, fuera de cualquier proyecto, para que me preguntes cuando quieras.",
  askName: "¿Cómo quieres llamarme?",
  acknowledgeName: (name) => `Entonces soy ${name}. ¡Encantado de conocerte! ¿En qué te ayudo?`,
  askIcon: () =>
    "¡Encantado de conocerte! Elige un emoji para mí, como ☕ para Cafe. O sáltalo y usaré la primera letra de mi nombre.",
  iconPlaceholder: "Elige un emoji",
  iconInvalid: "Usa un solo emoji.",
  skipIcon: "Omitir",
  skippedIcon: "Omitir",
  settingsTitle: "Bot",
  nameLabel: "Nombre",
  iconLabel: "Icono (emoji)",
  nameEmpty: "Escribe primero un nombre para mí.",
  nameTooLong: `Máximo ${MAX} caracteres.`,
  nameInvalid: "Ese nombre tiene caracteres que no puedo usar. Prueba con letras, números o emoji.",
  namePlaceholder: "Ponme un nombre",
  messagePlaceholder: "Escribe a tu asistente",
  send: "Enviar",
  noHostTitle: "Ningún host conectado",
  noHostBody:
    "Puedo conversar cuando haya un host conectado. Añade uno y vuelve; mi nombre queda guardado.",
  addHost: "Añadir host",
  offlineTitle: (host) => `${host} está sin conexión`,
  offlineBody:
    "Necesito un host conectado para responder. Reconéctalo y vuelve a enviar tu mensaje.",
  retry: "Reintentar",
  noProviderBody:
    "Ningún proveedor de agentes está listo en este host. Configúralo en Ajustes e inténtalo de nuevo.",
  startFailed: (message) => `No pude arrancar: ${message}`,
  starting: "Preparándome…",
  cleared: "Conversación borrada. Sigo recordando todo lo que me has contado.",
  needsYou: {
    title: "Te necesitan",
    untitled: "Agente sin título",
    reasonPermission: "Esperando permiso",
    reasonError: "Error",
    reasonFinished: "Terminado",
    showAll: (count) => `Ver todo (${count})`,
    showLess: "Ver menos",
    expand: "Mostrar la lista",
    collapse: "Ocultar la lista",
  },
};

const fr: BotCopy = {
  ...en,
  greeting: "Bonjour, je suis votre assistant personnel.",
  introduction:
    "Je vis ici, en dehors de tout projet, pour que vous me posiez vos questions quand vous voulez.",
  askName: "Comment voulez-vous m'appeler ?",
  acknowledgeName: (name) =>
    `Va pour ${name}. Ravi de vous rencontrer ! En quoi puis-je vous aider ?`,
  askIcon: () =>
    "Ravi de vous rencontrer ! Choisissez un emoji pour moi, comme ☕ pour Cafe. Ou passez, et j'utiliserai la première lettre de mon nom.",
  iconPlaceholder: "Choisissez un emoji",
  iconInvalid: "Utilisez un seul emoji.",
  skipIcon: "Passer",
  skippedIcon: "Passer",
  settingsTitle: "Bot",
  nameLabel: "Nom",
  iconLabel: "Icône (emoji)",
  nameEmpty: "Donnez-moi d'abord un nom.",
  nameTooLong: `${MAX} caractères maximum.`,
  nameInvalid:
    "Ce nom contient des caractères que je ne peux pas utiliser. Essayez lettres, chiffres ou emoji.",
  namePlaceholder: "Donnez-moi un nom",
  messagePlaceholder: "Écrivez à votre assistant",
  send: "Envoyer",
  noHostTitle: "Aucun hôte connecté",
  noHostBody:
    "Je peux discuter dès qu'un hôte est connecté. Ajoutez-en un et revenez ; mon nom est enregistré.",
  addHost: "Ajouter un hôte",
  offlineTitle: (host) => `${host} est hors ligne`,
  offlineBody:
    "J'ai besoin d'un hôte connecté pour répondre. Reconnectez-le puis renvoyez votre message.",
  retry: "Réessayer",
  noProviderBody:
    "Aucun fournisseur d'agent n'est prêt sur cet hôte. Configurez-en un dans les Réglages puis réessayez.",
  startFailed: (message) => `Je n'ai pas pu démarrer : ${message}`,
  starting: "Préparation…",
  cleared: "Conversation effacée. Je me souviens toujours de tout ce que vous m'avez dit.",
  needsYou: {
    title: "Besoin de vous",
    untitled: "Agent sans titre",
    reasonPermission: "En attente d'autorisation",
    reasonError: "Erreur",
    reasonFinished: "Terminé",
    showAll: (count) => `Tout afficher (${count})`,
    showLess: "Afficher moins",
    expand: "Afficher la liste",
    collapse: "Masquer la liste",
  },
};

const ptBR: BotCopy = {
  ...en,
  greeting: "Oi, eu sou o seu assistente pessoal.",
  introduction:
    "Moro aqui, fora de qualquer projeto, para você me perguntar o que quiser quando quiser.",
  askName: "Como você quer me chamar?",
  acknowledgeName: (name) => `Então sou ${name}. Prazer em conhecer você! Em que posso ajudar?`,
  askIcon: () =>
    "Prazer em conhecer você! Escolha um emoji para mim, como ☕ para Cafe. Ou pule e eu uso a primeira letra do meu nome.",
  iconPlaceholder: "Escolha um emoji",
  iconInvalid: "Use um único emoji.",
  skipIcon: "Pular",
  skippedIcon: "Pular",
  settingsTitle: "Bot",
  nameLabel: "Nome",
  iconLabel: "Ícone (emoji)",
  nameEmpty: "Digite um nome para mim primeiro.",
  nameTooLong: `No máximo ${MAX} caracteres.`,
  nameInvalid: "Esse nome tem caracteres que não posso usar. Tente letras, números ou emoji.",
  namePlaceholder: "Dê um nome para mim",
  messagePlaceholder: "Escreva para o seu assistente",
  send: "Enviar",
  noHostTitle: "Nenhum host conectado",
  noHostBody:
    "Posso conversar quando houver um host conectado. Adicione um e volte; meu nome fica salvo.",
  addHost: "Adicionar host",
  offlineTitle: (host) => `${host} está offline`,
  offlineBody:
    "Preciso de um host conectado para responder. Reconecte-o e envie a mensagem de novo.",
  retry: "Tentar de novo",
  noProviderBody:
    "Nenhum provedor de agente está pronto neste host. Configure um em Ajustes e tente de novo.",
  startFailed: (message) => `Não consegui iniciar: ${message}`,
  starting: "Preparando…",
  cleared: "Conversa limpa. Eu ainda lembro de tudo o que você me contou.",
  needsYou: {
    title: "Precisam de você",
    untitled: "Agente sem título",
    reasonPermission: "Aguardando permissão",
    reasonError: "Erro",
    reasonFinished: "Concluído",
    showAll: (count) => `Ver tudo (${count})`,
    showLess: "Ver menos",
    expand: "Mostrar a lista",
    collapse: "Ocultar a lista",
  },
};

const ru: BotCopy = {
  ...en,
  greeting: "Привет, я ваш личный помощник.",
  introduction: "Я живу здесь, вне любых проектов, так что спрашивайте меня когда угодно.",
  askName: "Как вы хотите меня назвать?",
  acknowledgeName: (name) => `Значит, я ${name}. Рад познакомиться! Чем могу помочь?`,
  askIcon: () =>
    "Рад знакомству! Выберите для меня эмодзи, например ☕ для Cafe. Или пропустите, и я возьму первую букву имени.",
  iconPlaceholder: "Выберите эмодзи",
  iconInvalid: "Используйте один эмодзи.",
  skipIcon: "Пропустить",
  skippedIcon: "Пропустить",
  settingsTitle: "Bot",
  nameLabel: "Имя",
  iconLabel: "Значок (эмодзи)",
  nameEmpty: "Сначала введите имя для меня.",
  nameTooLong: `Не больше ${MAX} символов.`,
  nameInvalid:
    "В этом имени есть символы, которые я не могу использовать. Попробуйте буквы, цифры или эмодзи.",
  namePlaceholder: "Дайте мне имя",
  messagePlaceholder: "Напишите помощнику",
  send: "Отправить",
  noHostTitle: "Нет подключённого хоста",
  noHostBody:
    "Я смогу общаться, когда подключится хост. Добавьте его и возвращайтесь; моё имя сохранено.",
  addHost: "Добавить хост",
  offlineTitle: (host) => `${host} не в сети`,
  offlineBody: "Для ответа нужен подключённый хост. Подключите его и отправьте сообщение ещё раз.",
  retry: "Повторить",
  noProviderBody:
    "На этом хосте нет готового провайдера агентов. Настройте его в Настройках и повторите.",
  startFailed: (message) => `Не удалось запуститься: ${message}`,
  starting: "Готовлюсь…",
  cleared: "Разговор очищен. Я по-прежнему помню всё, что вы мне рассказали.",
  needsYou: {
    title: "Нужны вы",
    untitled: "Агент без названия",
    reasonPermission: "Ждёт разрешения",
    reasonError: "Ошибка",
    reasonFinished: "Готово",
    showAll: (count) => `Показать все (${count})`,
    showLess: "Свернуть",
    expand: "Показать список",
    collapse: "Скрыть список",
  },
};

const zhCN: BotCopy = {
  ...en,
  greeting: "你好，我是你的个人助手。",
  introduction: "我不属于任何项目，随时都可以问我。",
  askName: "你想给我起什么名字？",
  acknowledgeName: (name) => `好的，我就叫${name}。很高兴认识你！有什么可以帮你？`,
  askIcon: () =>
    "很高兴认识你！请为我选一个表情符号，比如 Cafe 可以用 ☕。也可以跳过，我会用名字的首字母。",
  iconPlaceholder: "选一个表情符号",
  iconInvalid: "请只使用一个表情符号。",
  skipIcon: "跳过",
  skippedIcon: "跳过",
  settingsTitle: "Bot",
  nameLabel: "名称",
  iconLabel: "图标（表情符号）",
  nameEmpty: "请先给我起个名字。",
  nameTooLong: `最多 ${MAX} 个字符。`,
  nameInvalid: "这个名字包含我无法使用的字符，请使用文字、数字或表情符号。",
  namePlaceholder: "给我起个名字",
  messagePlaceholder: "给你的助手发消息",
  send: "发送",
  noHostTitle: "没有已连接的主机",
  noHostBody: "连接主机后我才能聊天。请先添加主机再回来，我的名字已保存。",
  addHost: "添加主机",
  offlineTitle: (host) => `${host} 已离线`,
  offlineBody: "我需要已连接的主机才能回复。请重新连接后再发送消息。",
  retry: "重试",
  noProviderBody: "此主机上没有可用的智能体提供方。请在设置中配置后重试。",
  startFailed: (message) => `我没能启动：${message}`,
  starting: "准备中…",
  cleared: "对话已清除。你告诉过我的一切我都还记得。",
  needsYou: {
    title: "需要你",
    untitled: "未命名智能体",
    reasonPermission: "等待授权",
    reasonError: "出错",
    reasonFinished: "已完成",
    showAll: (count) => `显示全部（${count}）`,
    showLess: "收起",
    expand: "展开列表",
    collapse: "隐藏列表",
  },
};

const ja: BotCopy = {
  ...en,
  greeting: "こんにちは、あなたのパーソナルアシスタントです。",
  introduction: "どのプロジェクトにも属さず、いつでも質問できる場所にいます。",
  askName: "私のことは何と呼びたいですか？",
  acknowledgeName: (name) => `${name}ですね。よろしくお願いします！何をお手伝いしましょう？`,
  askIcon: () =>
    "はじめまして！私のアイコンに絵文字を選んでください。たとえば Cafe なら ☕ です。スキップすると名前の頭文字になります。",
  iconPlaceholder: "絵文字を選んでください",
  iconInvalid: "絵文字は1つだけにしてください。",
  skipIcon: "スキップ",
  skippedIcon: "スキップ",
  settingsTitle: "Bot",
  nameLabel: "名前",
  iconLabel: "アイコン（絵文字）",
  nameEmpty: "まず名前を入力してください。",
  nameTooLong: `${MAX}文字以内にしてください。`,
  nameInvalid: "使えない文字が含まれています。文字、数字、絵文字をお試しください。",
  namePlaceholder: "名前をつけてください",
  messagePlaceholder: "アシスタントにメッセージ",
  send: "送信",
  noHostTitle: "接続中のホストがありません",
  noHostBody:
    "ホストに接続すると会話できます。ホストを追加してから戻ってください。名前は保存されています。",
  addHost: "ホストを追加",
  offlineTitle: (host) => `${host} はオフラインです`,
  offlineBody: "返信には接続中のホストが必要です。再接続してからもう一度送信してください。",
  retry: "再試行",
  noProviderBody:
    "このホストには利用可能なエージェントプロバイダーがありません。設定で用意してから再試行してください。",
  startFailed: (message) => `起動できませんでした: ${message}`,
  starting: "準備中…",
  cleared: "会話を消去しました。教えてもらったことはちゃんと覚えています。",
  needsYou: {
    title: "あなたの確認待ち",
    untitled: "名前のないエージェント",
    reasonPermission: "許可待ち",
    reasonError: "エラー",
    reasonFinished: "完了",
    showAll: (count) => `すべて表示（${count}）`,
    showLess: "一部のみ表示",
    expand: "一覧を表示",
    collapse: "一覧を隠す",
  },
};

const ko: BotCopy = {
  ...en,
  greeting: "안녕하세요, 저는 당신의 개인 비서예요.",
  introduction: "저는 어떤 프로젝트에도 속하지 않으니 언제든 편하게 물어보세요.",
  askName: "저를 뭐라고 부르고 싶으세요?",
  acknowledgeName: (name) => `${name}(으)로 할게요. 만나서 반가워요! 무엇을 도와드릴까요?`,
  askIcon: () =>
    "만나서 반가워요! 저를 나타낼 이모지를 골라 주세요. 예를 들어 Cafe는 ☕ 같은 거요. 건너뛰면 이름의 첫 글자를 쓸게요.",
  iconPlaceholder: "이모지를 골라 주세요",
  iconInvalid: "이모지는 하나만 입력해 주세요.",
  skipIcon: "건너뛰기",
  skippedIcon: "건너뛰기",
  settingsTitle: "Bot",
  nameLabel: "이름",
  iconLabel: "아이콘(이모지)",
  nameEmpty: "먼저 제 이름을 입력해 주세요.",
  nameTooLong: `${MAX}자 이하로 입력해 주세요.`,
  nameInvalid: "사용할 수 없는 문자가 있어요. 글자, 숫자, 이모지를 사용해 보세요.",
  namePlaceholder: "이름을 지어 주세요",
  messagePlaceholder: "비서에게 메시지 보내기",
  send: "보내기",
  noHostTitle: "연결된 호스트 없음",
  noHostBody:
    "호스트가 연결되면 대화할 수 있어요. 호스트를 추가하고 돌아오세요. 이름은 저장되어 있어요.",
  addHost: "호스트 추가",
  offlineTitle: (host) => `${host}이(가) 오프라인입니다`,
  offlineBody: "답하려면 연결된 호스트가 필요해요. 다시 연결한 뒤 메시지를 다시 보내 주세요.",
  retry: "다시 시도",
  noProviderBody:
    "이 호스트에 준비된 에이전트 제공자가 없어요. 설정에서 구성한 뒤 다시 시도해 주세요.",
  startFailed: (message) => `시작하지 못했어요: ${message}`,
  starting: "준비 중…",
  cleared: "대화를 지웠어요. 알려주신 내용은 계속 기억하고 있어요.",
  needsYou: {
    title: "확인이 필요해요",
    untitled: "이름 없는 에이전트",
    reasonPermission: "권한 대기 중",
    reasonError: "오류",
    reasonFinished: "완료",
    showAll: (count) => `모두 보기 (${count})`,
    showLess: "간단히 보기",
    expand: "목록 보기",
    collapse: "목록 숨기기",
  },
};

const ar: BotCopy = {
  ...en,
  greeting: "مرحبًا، أنا مساعدك الشخصي.",
  introduction: "أنا هنا خارج أي مشروع، لذا يمكنك أن تسألني في أي وقت.",
  askName: "ماذا تحب أن تسميني؟",
  acknowledgeName: (name) => `إذن اسمي ${name}. سعيد بلقائك! كيف أساعدك؟`,
  askIcon: () =>
    "سعيد بلقائك! اختر لي رمزًا تعبيريًا، مثل ☕ لـ Cafe. أو تخطَّ وسأستخدم أول حرف من اسمي.",
  iconPlaceholder: "اختر رمزًا تعبيريًا",
  iconInvalid: "استخدم رمزًا تعبيريًا واحدًا فقط.",
  skipIcon: "تخطٍّ",
  skippedIcon: "تخطٍّ",
  settingsTitle: "Bot",
  nameLabel: "الاسم",
  iconLabel: "الأيقونة (رمز تعبيري)",
  nameEmpty: "اكتب لي اسمًا أولًا.",
  nameTooLong: `الحد الأقصى ${MAX} حرفًا.`,
  nameInvalid: "يحتوي هذا الاسم على أحرف لا أستطيع استخدامها. جرّب حروفًا أو أرقامًا أو رموزًا تعبيرية.",
  namePlaceholder: "امنحني اسمًا",
  messagePlaceholder: "راسل مساعدك",
  send: "إرسال",
  noHostTitle: "لا يوجد مضيف متصل",
  noHostBody: "يمكنني الدردشة عند اتصال مضيف. أضف مضيفًا وعد؛ اسمي محفوظ.",
  addHost: "إضافة مضيف",
  offlineTitle: (host) => `${host} غير متصل`,
  offlineBody: "أحتاج إلى مضيف متصل للرد. أعد الاتصال ثم أرسل رسالتك مرة أخرى.",
  retry: "إعادة المحاولة",
  noProviderBody: "لا يوجد مزوّد وكلاء جاهز على هذا المضيف. اضبطه في الإعدادات ثم أعد المحاولة.",
  startFailed: (message) => `تعذّر البدء: ${message}`,
  starting: "جارٍ التحضير…",
  cleared: "تم مسح المحادثة. ما زلت أتذكر كل ما أخبرتني به.",
  needsYou: {
    title: "بحاجة إليك",
    untitled: "وكيل بلا عنوان",
    reasonPermission: "بانتظار الإذن",
    reasonError: "خطأ",
    reasonFinished: "اكتمل",
    showAll: (count) => `عرض الكل (${count})`,
    showLess: "عرض أقل",
    expand: "إظهار القائمة",
    collapse: "إخفاء القائمة",
  },
};

const COPY: Record<BotLocale, BotCopy> = {
  en,
  vi,
  es,
  fr,
  "pt-BR": ptBR,
  ru,
  "zh-CN": zhCN,
  ja,
  ko,
  ar,
};

/**
 * An explicit app language wins. Under "system" a Vietnamese system gets Vietnamese even though
 * the app has no Vietnamese locale.
 */
export function resolveBotLocale(
  language: AppLanguage,
  systemLocales: readonly string[],
): BotLocale {
  if (language === "system") {
    for (const locale of systemLocales) {
      const base = locale.toLowerCase().split("-", 1)[0];
      if (base === "vi") return "vi";
      if (resolveSupportedLocale("system", [locale]) !== "en" || base === "en") break;
    }
  }
  return resolveSupportedLocale(language, systemLocales);
}

export function getBotCopy(locale: BotLocale): BotCopy {
  return COPY[locale];
}
