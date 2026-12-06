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
}

const MAX = BOT_NAME_MAX_LENGTH;

const en: BotCopy = {
  title: "Bot",
  greeting: "Hi, I'm your personal assistant.",
  introduction: "I live here, outside any project, so you can ask me things whenever you like.",
  askName: "What would you like to call me?",
  acknowledgeName: (name) => `${name} it is. Nice to meet you! What can I help you with?`,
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
};

const vi: BotCopy = {
  title: "Bot",
  greeting: "Chào bạn, mình là trợ lý cá nhân của bạn.",
  introduction: "Mình ở ngay đây, không thuộc dự án nào, nên bạn có thể hỏi mình bất cứ lúc nào.",
  askName: "Bạn muốn đặt tên cho mình là gì?",
  acknowledgeName: (name) =>
    `Vậy mình là ${name} nhé. Rất vui được gặp bạn! Mình giúp gì được cho bạn?`,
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
};

const es: BotCopy = {
  ...en,
  greeting: "¡Hola! Soy tu asistente personal.",
  introduction: "Vivo aquí, fuera de cualquier proyecto, para que me preguntes cuando quieras.",
  askName: "¿Cómo quieres llamarme?",
  acknowledgeName: (name) => `Entonces soy ${name}. ¡Encantado de conocerte! ¿En qué te ayudo?`,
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
};

const fr: BotCopy = {
  ...en,
  greeting: "Bonjour, je suis votre assistant personnel.",
  introduction:
    "Je vis ici, en dehors de tout projet, pour que vous me posiez vos questions quand vous voulez.",
  askName: "Comment voulez-vous m'appeler ?",
  acknowledgeName: (name) =>
    `Va pour ${name}. Ravi de vous rencontrer ! En quoi puis-je vous aider ?`,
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
};

const ptBR: BotCopy = {
  ...en,
  greeting: "Oi, eu sou o seu assistente pessoal.",
  introduction:
    "Moro aqui, fora de qualquer projeto, para você me perguntar o que quiser quando quiser.",
  askName: "Como você quer me chamar?",
  acknowledgeName: (name) => `Então sou ${name}. Prazer em conhecer você! Em que posso ajudar?`,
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
};

const ru: BotCopy = {
  ...en,
  greeting: "Привет, я ваш личный помощник.",
  introduction: "Я живу здесь, вне любых проектов, так что спрашивайте меня когда угодно.",
  askName: "Как вы хотите меня назвать?",
  acknowledgeName: (name) => `Значит, я ${name}. Рад познакомиться! Чем могу помочь?`,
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
};

const zhCN: BotCopy = {
  ...en,
  greeting: "你好，我是你的个人助手。",
  introduction: "我不属于任何项目，随时都可以问我。",
  askName: "你想给我起什么名字？",
  acknowledgeName: (name) => `好的，我就叫${name}。很高兴认识你！有什么可以帮你？`,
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
};

const ja: BotCopy = {
  ...en,
  greeting: "こんにちは、あなたのパーソナルアシスタントです。",
  introduction: "どのプロジェクトにも属さず、いつでも質問できる場所にいます。",
  askName: "私のことは何と呼びたいですか？",
  acknowledgeName: (name) => `${name}ですね。よろしくお願いします！何をお手伝いしましょう？`,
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
};

const ko: BotCopy = {
  ...en,
  greeting: "안녕하세요, 저는 당신의 개인 비서예요.",
  introduction: "저는 어떤 프로젝트에도 속하지 않으니 언제든 편하게 물어보세요.",
  askName: "저를 뭐라고 부르고 싶으세요?",
  acknowledgeName: (name) => `${name}(으)로 할게요. 만나서 반가워요! 무엇을 도와드릴까요?`,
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
};

const ar: BotCopy = {
  ...en,
  greeting: "مرحبًا، أنا مساعدك الشخصي.",
  introduction: "أنا هنا خارج أي مشروع، لذا يمكنك أن تسألني في أي وقت.",
  askName: "ماذا تحب أن تسميني؟",
  acknowledgeName: (name) => `إذن اسمي ${name}. سعيد بلقائك! كيف أساعدك؟`,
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
