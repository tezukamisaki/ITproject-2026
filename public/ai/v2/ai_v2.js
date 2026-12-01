(() => {
  const MAX_LEN = 2000;

  let activeConversationId = null;
  let isSending = false;

  const newChatBtn = document.getElementById('newChatBtn');
  const conversationListEl = document.getElementById('conversationList');
  const conversationCountEl = document.getElementById('conversationCount');
  const currentTitleEl = document.getElementById('currentConversationTitle');
  const currentIdBadgeEl = document.getElementById('currentConversationIdBadge');
  const errorBannerEl = document.getElementById('errorBanner');
  const chatMessagesEl = document.getElementById('chatMessages');
  const chatForm = document.getElementById('chatForm');
  const questionInput = document.getElementById('questionInput');
  const charCounterEl = document.getElementById('charCounter');
  const sendBtn = document.getElementById('sendBtn');

  function showError(message) {
    errorBannerEl.textContent = message;
    errorBannerEl.classList.remove('hidden');
  }

  function clearError() {
    errorBannerEl.textContent = '';
    errorBannerEl.classList.add('hidden');
  }

  function updateCharCounter() {
    const len = questionInput.value.length;
    charCounterEl.textContent = `${len} / ${MAX_LEN}文字`;
  }

  function setSendingState(sending) {
    isSending = sending;
    sendBtn.disabled = sending;
    newChatBtn.disabled = sending;
    sendBtn.textContent = sending ? 'AIが回答を作成中...' : '送信する';
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDate(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('ja-JP', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  // 会話一覧の描画
  function renderConversationList(conversations) {
    conversationCountEl.textContent = `${conversations.length}件`;

    if (!conversations.length) {
      conversationListEl.innerHTML =
        '<p class="text-xs text-slate-400 py-4 text-center">保存された会話はありません</p>';
      return;
    }

    conversationListEl.innerHTML = conversations
      .map((conv) => {
        const isActive = conv.id === activeConversationId;
        const activeClass = isActive
          ? 'bg-blue-50 border-blue-300 text-blue-900 font-semibold'
          : 'bg-white border-transparent hover:bg-slate-50 text-slate-700';
        return `
          <button
            type="button"
            data-conv-id="${conv.id}"
            class="w-full text-left px-3 py-2.5 rounded-lg border text-xs sm:text-sm transition cursor-pointer ${activeClass}"
          >
            <div class="truncate">${escapeHtml(conv.title)}</div>
            <div class="text-[11px] text-slate-400 mt-0.5">${formatDate(conv.updatedAt)}</div>
          </button>
        `;
      })
      .join('');

    conversationListEl.querySelectorAll('button[data-conv-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isSending) return;
        const id = Number(btn.getAttribute('data-conv-id'));
        if (id && id !== activeConversationId) {
          selectConversation(id);
        }
      });
    });
  }

  // メッセージ履歴の描画（最大20往復）
  function renderTurns(turns) {
    if (!turns || turns.length === 0) {
      chatMessagesEl.innerHTML = `
        <div class="text-center text-sm text-slate-400 py-16">
          この会話にはまだ履歴がありません。最初の質問を送信してください。
        </div>
      `;
      return;
    }

    chatMessagesEl.innerHTML = turns
      .map(
        (turn) => `
        <div class="space-y-3">
          <!-- ユーザーの質問 -->
          <div class="flex justify-end">
            <div class="max-w-[82%] rounded-2xl rounded-tr-sm bg-blue-600 text-white px-4 py-3 text-sm shadow-xs">
              <div class="whitespace-pre-wrap break-words leading-relaxed">${escapeHtml(turn.userQuestion)}</div>
              <div class="text-[10px] text-blue-100 mt-1 text-right">${formatDate(turn.createdAt)}</div>
            </div>
          </div>
          <!-- AIの回答 -->
          <div class="flex justify-start">
            <div class="max-w-[85%] rounded-2xl rounded-tl-sm bg-white border border-slate-200 text-slate-800 px-4 py-3 text-sm shadow-xs">
              <div class="text-[11px] font-bold text-slate-500 mb-1">AI回答</div>
              <div class="whitespace-pre-wrap break-words leading-relaxed">${escapeHtml(turn.modelAnswer)}</div>
            </div>
          </div>
        </div>
      `
      )
      .join('');

    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  }

  // 会話一覧をサーバーから取得
  async function fetchConversations() {
    const res = await fetch('/api/ai/v2/conversations');
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || '会話一覧の取得に失敗しました。');
    }
    return data.conversations || [];
  }

  // 新しい会話を作成して選択状態にする
  async function createNewConversation() {
    clearError();
    const res = await fetch('/api/ai/v2/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || '新しい会話の作成に失敗しました。');
    }

    activeConversationId = data.conversation.id;
    currentTitleEl.textContent = data.conversation.title;
    currentIdBadgeEl.textContent = `ID: ${data.conversation.id}`;
    renderTurns([]);

    const list = await fetchConversations();
    renderConversationList(list);
  }

  // 指定した会話を選択して履歴を表示
  async function selectConversation(conversationId) {
    clearError();
    const res = await fetch(`/api/ai/v2/conversations/${conversationId}/turns`);
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || '会話履歴の取得に失敗しました。');
    }

    activeConversationId = data.conversation.id;
    currentTitleEl.textContent = data.conversation.title;
    currentIdBadgeEl.textContent = `ID: ${data.conversation.id}`;
    renderTurns(data.turns || []);

    const list = await fetchConversations();
    renderConversationList(list);
  }

  // 初期ロード処理
  async function init() {
    try {
      const list = await fetchConversations();
      if (list.length > 0) {
        await selectConversation(list[0].id);
      } else {
        await createNewConversation();
      }
    } catch (err) {
      showError(err.message || '初期データの読み込みに失敗しました。');
    }
  }

  // 新規会話ボタン
  newChatBtn.addEventListener('click', async () => {
    if (isSending) return;
    try {
      await createNewConversation();
      questionInput.focus();
    } catch (err) {
      showError(err.message);
    }
  });

  // 質問送信フォーム
  chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSending) return;

    const question = questionInput.value.trim();
    if (!question) {
      showError('質問内容を入力してください。');
      questionInput.focus();
      return;
    }

    clearError();
    setSendingState(true);

    try {
      if (!activeConversationId) {
        await createNewConversation();
      }

      const res = await fetch(`/api/ai/v2/conversations/${activeConversationId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data?.error?.message || 'AIからの回答取得に失敗しました。');
      }

      // 成功時のみ入力欄をクリアし、最新履歴と一覧を再取得
      questionInput.value = '';
      updateCharCounter();
      await selectConversation(activeConversationId);
    } catch (err) {
      // 失敗時は入力テキストを残してそのまま再送できるようにする
      showError(err.message || '送信中にエラーが発生しました。');
    } finally {
      setSendingState(false);
    }
  });

  questionInput.addEventListener('input', updateCharCounter);

  init();
})();