/**
 * The words of the Việc column, the task forms and the reply chip. Locales other than English and
 * Vietnamese inherit English through `BotCopy`, like the rest of the Bot's lines.
 */
export interface BotTasksCopy {
  title: string;
  add: string;
  /** The header button that opens the column on a screen too narrow to show it beside the chat. */
  open: (needsUserCount: number) => string;
  /** The header button that hides or shows the column on a wide screen. */
  hideColumn: string;
  showColumn: string;
  empty: string;
  loading: string;
  loadFailed: string;
  groups: { needsYou: string; running: string; queued: string; done: string };
  /** The sessions that wait for the user and the workers the Bot started, moved into the column. */
  sessions: { needsYou: string; working: string };
  status: {
    waiting: string;
    /** A running task whose Bot waits at a permission box in the chat. */
    permission: string;
    failed: string;
    running: string;
    queued: string;
    next: string;
    done: string;
    cancelled: string;
  };
  author: { user: string; agent: string; agentNamed: (title: string) => string };
  rowMeta: (number: number, author: string) => string;
  actions: {
    details: string;
    edit: string;
    first: string;
    cancel: string;
    retry: string;
    reply: string;
    menu: (title: string) => string;
  };
  cancelRunning: {
    title: (number: number) => string;
    body: string;
    confirm: string;
    keep: string;
  };
  form: {
    addTitle: string;
    editTitle: (number: number) => string;
    titleLabel: string;
    titlePlaceholder: string;
    descriptionLabel: string;
    descriptionPlaceholder: string;
    add: string;
    save: string;
    cancel: string;
    titleEmpty: string;
    titleTooLong: (max: number) => string;
    descriptionTooLong: (max: number) => string;
    failed: (message: string) => string;
    /** Shown when editing a task that waits on a question. */
    voidsQuestion: string;
    /** A retried add whose first try was saved and is already running. */
    addedEarlier: string;
  };
  detail: {
    description: string;
    /** Why the daemon itself parked the task. */
    why: string;
    question: string;
    result: string;
    error: string;
    replies: string;
    close: string;
    replyInChat: string;
  };
  actionFailed: (message: string) => string;
  /** What the queue says when the Bot could not be opened; keys are `queues[].blocked` codes. */
  blocked: {
    opening: string;
    unknown: string;
    notSetUp: { title: string; body: string; action: string };
    noReadyProvider: { title: string; body: string };
    providerNotReady: { title: string; body: string };
    modelNotFound: { title: string; body: string };
    openFailed: { title: string; body: string };
  };
  reply: {
    chip: (number: number, title: string) => string;
    remove: string;
    /** What the send button is called while answering a task. */
    submit: (number: number) => string;
    sent: (number: number) => string;
    /** A reply is text only; files attached to the message cannot go with it. */
    noAttachments: string;
    /** The task no longer waits, so the answer cannot go to it. */
    notWaiting: string;
    /** The Bot asked another question while the user typed; the text is kept and not sent. */
    questionChanged: string;
    /** The task list could not be read (just reloaded, offline): the text is kept. */
    listUnavailable: string;
    /** An answer is already on its way; the new one is not sent. */
    sending: string;
  };
  /** The codes of `waitingReason` the daemon sets, and the line for a code this app does not know. */
  reasons: { known: Record<string, string>; unknown: string };
  showMoreDone: (count: number) => string;
  showLessDone: string;
  /** The tasks this Main session gave to Bots, as a pill above its message box. */
  delegated: {
    panelTitle: string;
    waitingOne: (botName: string) => string;
    waitingMany: (count: number) => string;
    failed: (count: number) => string;
    given: (count: number) => string;
    /** The line under a task's title: the Bot, the number, the state. */
    rowMeta: (botName: string, number: number, status: string) => string;
    pillLabel: (text: string) => string;
    /**
     * The task's Bot is on this Main's host, and the app shows the Bots of another one. It does not
     * name the Bot: the app holds only the names of the host it shows.
     */
    otherHost: (taskHost: string, shownHost: string) => string;
  };
  /** Read out with the number on a Bot's sidebar row. */
  sidebarNeedsUser: (count: number) => string;
}

export const botTasksEn: BotTasksCopy = {
  title: "Tasks",
  add: "Add task",
  open: (count) => {
    if (count === 0) return "Tasks";
    return count === 1 ? "Tasks, 1 needs you" : `Tasks, ${count} need you`;
  },
  hideColumn: "Hide tasks",
  showColumn: "Show tasks",
  empty: "No tasks yet",
  loading: "Loading tasks…",
  loadFailed: "Could not load the tasks.",
  groups: { needsYou: "Needs you", running: "Working", queued: "Queue", done: "Done" },
  sessions: { needsYou: "Sessions waiting for you", working: "Workers running" },
  status: {
    waiting: "Needs you",
    permission: "Waiting for your permission",
    failed: "Failed",
    running: "Working",
    queued: "Queued",
    next: "Next",
    done: "Done",
    cancelled: "Cancelled",
  },
  author: {
    user: "You gave it",
    agent: "Main gave it",
    agentNamed: (title) => `Main “${title}”`,
  },
  rowMeta: (number, author) => `#${number} · ${author}`,
  actions: {
    details: "View details",
    edit: "Edit",
    first: "Do first",
    cancel: "Cancel task",
    retry: "Run again",
    reply: "Reply",
    menu: (title) => `Actions for ${title}`,
  },
  cancelRunning: {
    title: (number) => `Cancel task #${number}?`,
    body: "The Bot is working on it. Cancelling stops its running turn and tells it to stop the workers it started for this task.",
    confirm: "Cancel task",
    keep: "Keep it",
  },
  form: {
    addTitle: "Add task",
    editTitle: (number) => `Edit task #${number}`,
    titleLabel: "Title",
    titlePlaceholder: "What needs doing",
    descriptionLabel: "Description (optional)",
    descriptionPlaceholder: "Anything the Bot should know",
    add: "Add",
    save: "Save",
    cancel: "Cancel",
    titleEmpty: "A title is required.",
    titleTooLong: (max) => `At most ${max} characters.`,
    descriptionTooLong: (max) => `At most ${max} characters.`,
    failed: (message) => `Could not save the task: ${message}`,
    voidsQuestion:
      "Saving new words sends this task back to the front of the queue. The Bot's question no longer counts, and it asks again if it needs to.",
    addedEarlier:
      "The first try was saved and the Bot is already on it, so your new words were not added. Press Add again to make them a new task.",
  },
  detail: {
    description: "Description",
    why: "Why it waits",
    question: "The Bot asks",
    result: "Result",
    error: "Error",
    replies: "Your answers",
    close: "Close",
    replyInChat: "Reply in the chat",
  },
  actionFailed: (message) => `Could not do that: ${message}`,
  blocked: {
    opening: "Opening the Bot…",
    unknown: "The Bot has not started these tasks yet.",
    notSetUp: {
      title: "Set up this Bot first",
      body: "Its tasks wait until the Bot is set up. Send it a message to start it.",
      action: "Message the Bot",
    },
    noReadyProvider: {
      title: "No agent provider is ready",
      body: "Turn on and sign in to a provider in Settings. The tasks start as soon as one is ready.",
    },
    providerNotReady: {
      title: "This Bot's provider is not ready",
      body: "Sign in to the provider this Bot uses, or choose another one in its profile.",
    },
    modelNotFound: {
      title: "This Bot's model was not found",
      body: "Choose a model its provider offers, in the Bot's profile.",
    },
    openFailed: {
      title: "The Bot could not be opened",
      body: "Alp will try again. If it keeps failing, check the provider in Settings.",
    },
  },
  reply: {
    chip: (number, title) => `Reply to #${number} · ${title}`,
    remove: "Stop replying to this task",
    submit: (number) => `Send answer to #${number}`,
    sent: (number) => `Answer sent for #${number}`,
    listUnavailable:
      "The tasks could not be read yet, so the answer was not sent. Your text is kept. Try again when the host is connected.",
    sending: "An answer is already being sent. Your text is kept.",
    questionChanged:
      "The Bot asked a different question. Your text is kept. Read the new question, then send again.",
    notWaiting:
      "This task no longer waits for an answer. Remove the reply chip to send the text as a chat message.",
    noAttachments:
      "An answer to a task is text only. Remove the attachments, or stop replying to the task to send them in the chat.",
  },
  reasons: {
    known: {
      no_report: "The Bot stopped without reporting a result",
      stopped: "The turn was stopped before the Bot reported",
    },
    unknown: "Waiting for you",
  },
  showMoreDone: (count) => `Show more (${count})`,
  showLessDone: "Show less",
  delegated: {
    panelTitle: "Tasks given",
    waitingOne: (botName) => `${botName} · Needs you`,
    waitingMany: (count) => (count === 1 ? "1 task needs you" : `${count} tasks need you`),
    failed: (count) => `${count} failed`,
    given: (count) => (count === 1 ? "1 task given" : `${count} tasks given`),
    rowMeta: (botName, number, status) => `${botName} · #${number} · ${status}`,
    pillLabel: (text) => `Tasks given to Bots: ${text}`,
    otherHost: (taskHost, shownHost) =>
      `This task's Bot is on ${taskHost}, and this app shows the Bots of ${shownHost}. Open Alp on ${taskHost} to answer it.`,
  },
  sidebarNeedsUser: (count) => (count === 1 ? "1 task needs you" : `${count} tasks need you`),
};

export const botTasksVi: BotTasksCopy = {
  title: "Việc",
  add: "Thêm việc",
  open: (count) => (count > 0 ? `Việc, ${count} việc cần anh` : "Việc"),
  hideColumn: "Ẩn cột Việc",
  showColumn: "Hiện cột Việc",
  empty: "Chưa có việc",
  loading: "Đang tải việc…",
  loadFailed: "Không tải được danh sách việc.",
  groups: { needsYou: "Cần anh", running: "Đang làm", queued: "Hàng chờ", done: "Đã xong" },
  sessions: { needsYou: "Phiên chờ anh", working: "Worker đang chạy" },
  status: {
    waiting: "Chờ anh",
    permission: "Chờ anh cho phép",
    failed: "Lỗi",
    running: "Đang làm",
    queued: "Chờ",
    next: "Kế tiếp",
    done: "Xong",
    cancelled: "Đã huỷ",
  },
  author: {
    user: "Anh giao",
    agent: "Main giao",
    agentNamed: (title) => `Main “${title}”`,
  },
  rowMeta: (number, author) => `#${number} · ${author}`,
  actions: {
    details: "Xem chi tiết",
    edit: "Sửa",
    first: "Làm trước",
    cancel: "Huỷ việc",
    retry: "Làm lại",
    reply: "Trả lời",
    menu: (title) => `Thao tác cho việc ${title}`,
  },
  cancelRunning: {
    title: (number) => `Huỷ việc #${number}?`,
    body: "Bot đang làm việc này. Huỷ sẽ dừng lượt đang chạy của Bot và báo Bot dừng các worker đã mở cho việc này.",
    confirm: "Huỷ việc",
    keep: "Giữ lại",
  },
  form: {
    addTitle: "Thêm việc",
    editTitle: (number) => `Sửa việc #${number}`,
    titleLabel: "Tiêu đề",
    titlePlaceholder: "Việc cần làm",
    descriptionLabel: "Mô tả (tuỳ chọn)",
    descriptionPlaceholder: "Điều Bot cần biết thêm",
    add: "Thêm",
    save: "Lưu",
    cancel: "Thôi",
    titleEmpty: "Cần có tiêu đề.",
    titleTooLong: (max) => `Tối đa ${max} ký tự.`,
    descriptionTooLong: (max) => `Tối đa ${max} ký tự.`,
    failed: (message) => `Không lưu được việc: ${message}`,
    voidsQuestion:
      "Lưu chữ mới sẽ đưa việc này về đầu hàng. Câu hỏi của Bot không còn hiệu lực, Bot sẽ hỏi lại nếu cần.",
    addedEarlier:
      "Lần thêm trước đã được lưu và Bot đang làm việc đó, nên chữ mới chưa được thêm. Bấm Thêm lần nữa để tạo việc mới từ chữ này.",
  },
  detail: {
    description: "Mô tả",
    why: "Vì sao đang chờ",
    question: "Bot hỏi",
    result: "Kết quả",
    error: "Lỗi",
    replies: "Anh đã trả lời",
    close: "Đóng",
    replyInChat: "Trả lời trong chat",
  },
  actionFailed: (message) => `Không làm được: ${message}`,
  blocked: {
    opening: "Đang mở Bot…",
    unknown: "Bot chưa bắt đầu những việc này.",
    notSetUp: {
      title: "Cần thiết lập Bot này trước",
      body: "Việc đang chờ cho tới khi Bot được thiết lập. Gửi một tin cho Bot để bắt đầu.",
      action: "Gửi tin cho Bot",
    },
    noReadyProvider: {
      title: "Chưa có provider nào sẵn sàng",
      body: "Bật và đăng nhập một provider trong Cài đặt. Việc sẽ chạy ngay khi có provider sẵn sàng.",
    },
    providerNotReady: {
      title: "Provider của Bot này chưa sẵn sàng",
      body: "Đăng nhập provider mà Bot dùng, hoặc chọn provider khác trong hồ sơ của Bot.",
    },
    modelNotFound: {
      title: "Không tìm thấy model của Bot này",
      body: "Chọn một model mà provider có, trong hồ sơ của Bot.",
    },
    openFailed: {
      title: "Không mở được Bot",
      body: "Alp sẽ thử lại. Nếu vẫn lỗi, kiểm tra provider trong Cài đặt.",
    },
  },
  reply: {
    chip: (number, title) => `Trả lời #${number} · ${title}`,
    remove: "Bỏ trả lời việc này",
    submit: (number) => `Gửi câu trả lời cho #${number}`,
    sent: (number) => `Đã gửi câu trả lời cho #${number}`,
    questionChanged: "Bot đã hỏi câu khác. Chữ của anh vẫn còn. Đọc câu hỏi mới rồi gửi lại.",
    listUnavailable:
      "Chưa đọc được danh sách việc nên câu trả lời chưa được gửi. Chữ của anh vẫn còn. Thử lại khi máy chủ đã kết nối.",
    sending: "Một câu trả lời đang được gửi. Chữ của anh vẫn còn.",
    notWaiting:
      "Việc này không còn chờ câu trả lời. Bỏ chip trả lời để gửi chữ này thành tin chat.",
    noAttachments:
      "Câu trả lời cho việc chỉ gửi được chữ. Bỏ tệp đính kèm, hoặc bỏ trả lời việc để gửi chúng trong chat.",
  },
  reasons: {
    known: {
      no_report: "Bot dừng mà chưa báo kết quả",
      stopped: "Lượt làm việc bị dừng trước khi Bot báo kết quả",
    },
    unknown: "Đang chờ anh",
  },
  showMoreDone: (count) => `Xem thêm (${count})`,
  showLessDone: "Thu gọn",
  delegated: {
    panelTitle: "Việc đã giao",
    waitingOne: (botName) => `${botName} · Chờ anh`,
    waitingMany: (count) => `${count} việc chờ anh`,
    failed: (count) => `${count} việc lỗi`,
    given: (count) => `${count} việc đã giao`,
    rowMeta: (botName, number, status) => `${botName} · #${number} · ${status}`,
    pillLabel: (text) => `Việc đã giao cho Bot: ${text}`,
    otherHost: (taskHost, shownHost) =>
      `Bot của việc này ở máy ${taskHost}, còn app đang hiện Bot của máy ${shownHost}. Mở Alp trên máy ${taskHost} để trả lời.`,
  },
  sidebarNeedsUser: (count) => `${count} việc cần anh`,
};
