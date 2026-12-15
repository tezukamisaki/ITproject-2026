(() => {
  const container = document.getElementById('chatV2Room');
  if (!container) return;

  const roomId = Number(container.dataset.roomId);
  const maxSeats = Number(container.dataset.maxSeats || 5);
  const maxCommentLength = Number(container.dataset.maxCommentLength || 200);
  let expiresAt = container.dataset.expiresAt || '';

  const errorBanner = document.getElementById('errorBanner');
  const remainingBadge = document.getElementById('remainingBadge');
  const authGateSection = document.getElementById('authGateSection');
  const roomActiveSection = document.getElementById('roomActiveSection');
  const joinRoomForm = document.getElementById('joinRoomForm');
  const userNameInput = document.getElementById('userNameInput');
  const joinPasswordInput = document.getElementById('joinPasswordInput');
  const joinSubmitBtn = document.getElementById('joinSubmitBtn');
  const seatChips = document.getElementById('seatChips');
  const leaveRoomBtn = document.getElementById('leaveRoomBtn');
  const messageTimeline = document.getElementById('messageTimeline');
  const messageForm = document.getElementById('messageForm');
  const commentInput = document.getElementById('commentInput');
  const charCounter = document.getElementById('charCounter');
  const sendMessageBtn = document.getElementById('sendMessageBtn');

  if (!joinRoomForm) return;

  const storageKeyToken = `chat_v2_seat_token_${roomId}`;
  const storageKeyName = 'chat_v2_user_name';

  let currentSeatToken = sessionStorage.getItem(storageKeyToken) || '';
  let currentSeatNo = null;
  let heartbeatTimer = null;
  const renderedMessageIds = new Set();

  const savedName = sessionStorage.getItem(storageKeyName);
  if (savedName) {
    userNameInput.value = savedName;
  }

  const socket =
    typeof window.io === 'function'
      ? window.io({ path: '/socket.io-v2' })
      : null;

  function showError(message) {
    errorBanner.textContent = message;
    errorBanner.classList.add('visible');
  }

  function clearError() {
    errorBanner.classList.remove('visible');
  }

  function formatRemaining(expiresAtIso) {
    const diffMs = new Date(expiresAtIso).getTime() - Date.now();
    if (Number.isNaN(diffMs) || diffMs <= 0) {
      return '終了（期限満了）';
    }
    const totalSec = Math.ceil(diffMs / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `残り ${min}分${String(sec).padStart(2, '0')}秒`;
  }

  function formatTime(isoStr) {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('ja-JP', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function renderSeats(members, mySeatNo) {
    seatChips.innerHTML = '';
    const map = new Map(members.map((m) => [Number(m.seatNo), m.userName]));

    for (let seatNo = 1; seatNo <= maxSeats; seatNo++) {
      const chip = document.createElement('span');
      if (map.has(seatNo)) {
        const isMe = seatNo === mySeatNo;
        chip.className = isMe ? 'seat-chip occupied me' : 'seat-chip occupied';
        chip.textContent = `席${seatNo}: ${map.get(seatNo)}${isMe ? '（あなた）' : ''}`;
      } else {
        chip.className = 'seat-chip';
        chip.textContent = `席${seatNo}: 空席`;
      }
      seatChips.appendChild(chip);
    }
  }

  function appendMessageItem(msg, autoScroll = true) {
    const id = Number(msg.id);
    if (renderedMessageIds.has(id)) return;
    renderedMessageIds.add(id);

    const emptyEl = messageTimeline.querySelector('.empty-messages');
    if (emptyEl) {
      emptyEl.remove();
    }

    const isMine = Number(msg.seatNo) === currentSeatNo;
    const item = document.createElement('div');
    item.className = isMine ? 'message-item mine' : 'message-item';

    const meta = document.createElement('div');
    meta.className = 'message-meta';

    const author = document.createElement('span');
    author.className = 'message-author';
    author.textContent = `[席${msg.seatNo}] ${msg.userName}${isMine ? '（あなた）' : ''}`;

    const time = document.createElement('span');
    time.textContent = formatTime(msg.createdAt);

    meta.appendChild(author);
    meta.appendChild(time);

    const body = document.createElement('div');
    body.className = 'message-body';
    body.textContent = msg.comment;

    item.appendChild(meta);
    item.appendChild(body);
    messageTimeline.appendChild(item);

    if (autoScroll) {
      messageTimeline.scrollTop = messageTimeline.scrollHeight;
    }
  }

  function syncMessages(messages) {
    if (!Array.isArray(messages)) return;
    if (messages.length === 0 && renderedMessageIds.size === 0) {
      messageTimeline.innerHTML =
        '<div class="empty-messages">まだメッセージはありません。最初のコメントを送信してみましょう。</div>';
      return;
    }
    messages.forEach((m) => appendMessageItem(m, false));
    messageTimeline.scrollTop = messageTimeline.scrollHeight;
  }

  function subscribeSocket() {
    if (!socket || !currentSeatToken) return;
    socket.emit('chat_v2:subscribe', {
      roomId,
      seatToken: currentSeatToken,
    });
  }

  function enterActiveView(data) {
    currentSeatToken = data.seat.seatToken;
    currentSeatNo = Number(data.seat.seatNo);
    sessionStorage.setItem(storageKeyToken, currentSeatToken);
    sessionStorage.setItem(storageKeyName, data.seat.userName);

    if (data.room && data.room.expiresAt) {
      expiresAt = data.room.expiresAt;
    }

    renderedMessageIds.clear();
    messageTimeline.innerHTML = '';

    authGateSection.classList.add('hidden');
    roomActiveSection.classList.remove('hidden');

    renderSeats(data.members || [], currentSeatNo);
    syncMessages(data.messages || []);
    subscribeSocket();

    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(pollRoomState, 5000);
    commentInput.focus();
  }

  function exitToAuthGate(message) {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    currentSeatToken = '';
    currentSeatNo = null;
    renderedMessageIds.clear();
    messageTimeline.innerHTML = '';
    sessionStorage.removeItem(storageKeyToken);
    roomActiveSection.classList.add('hidden');
    authGateSection.classList.remove('hidden');
    if (message) showError(message);
  }

  async function pollRoomState() {
    if (!currentSeatToken) return;
    try {
      const res = await fetch(
        `/api/chat/v2/rooms/${roomId}/state?seatToken=${encodeURIComponent(currentSeatToken)}`
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        exitToAuthGate(data.message || 'セッションが終了しました。再度入室してください。');
        return;
      }
      if (data.room && data.room.expiresAt) {
        expiresAt = data.room.expiresAt;
      }
      currentSeatNo = Number(data.seatNo);
      renderSeats(data.members || [], currentSeatNo);
      syncMessages(data.messages || []);
    } catch {
      // 一時的な通信エラーは次回ポーリングで再確認
    }
  }

  if (socket) {
    socket.on('connect', () => {
      if (currentSeatToken) {
        subscribeSocket();
      }
    });

    socket.on('chat_v2:new_message', (payload) => {
      if (!payload || Number(payload.roomId) !== roomId || !currentSeatToken) return;
      if (payload.message) {
        appendMessageItem(payload.message, true);
      }
    });

    socket.on('chat_v2:members_updated', (payload) => {
      if (!payload || Number(payload.roomId) !== roomId || !currentSeatToken) return;
      if (Array.isArray(payload.members)) {
        renderSeats(payload.members, currentSeatNo);
      }
    });

    socket.on('chat_v2:room_closed', (payload) => {
      if (!payload || Number(payload.roomId) !== roomId) return;
      exitToAuthGate(payload.message || 'このルームは終了しました。');
    });

    socket.on('chat_v2:auth_required', (payload) => {
      if (!currentSeatToken) return;
      exitToAuthGate(payload?.message || '入室認証が必要です。');
    });
  }

  joinRoomForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();

    const password = joinPasswordInput.value;
    const userName = userNameInput.value;

    if (!password || !password.trim()) {
      showError('パスワードを入力してください。');
      return;
    }

    joinSubmitBtn.disabled = true;
    try {
      const res = await fetch(`/api/chat/v2/rooms/${roomId}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password,
          userName,
          seatToken: currentSeatToken || undefined,
        }),
      });
      const data = await res.json();

      if (!res.ok || !data.ok) {
        joinPasswordInput.value = '';
        showError(data.message || '入室に失敗しました。');
        return;
      }

      joinPasswordInput.value = '';
      enterActiveView(data);
    } catch {
      showError('通信エラーが発生しました。再試行してください。');
    } finally {
      joinSubmitBtn.disabled = false;
    }
  });

  commentInput.addEventListener('input', () => {
    const len = Array.from(commentInput.value).length;
    charCounter.textContent = `${len}/${maxCommentLength}`;
  });

  messageForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();

    if (!currentSeatToken) {
      exitToAuthGate('入室認証が必要です。');
      return;
    }

    const rawComment = commentInput.value;
    if (!rawComment.trim()) {
      showError('メッセージを入力してください（空白のみは送信できません）。');
      return;
    }
    if (Array.from(rawComment.trim()).length > maxCommentLength) {
      showError(`メッセージは${maxCommentLength}文字以内で入力してください。`);
      return;
    }

    sendMessageBtn.disabled = true;
    try {
      const res = await fetch(`/api/chat/v2/rooms/${roomId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seatToken: currentSeatToken,
          comment: rawComment,
        }),
      });
      const data = await res.json();

      if (!res.ok || !data.ok) {
        if (res.status === 401 || res.status === 410) {
          exitToAuthGate(data.message || 'このルームは終了しました。');
          return;
        }
        showError(data.message || 'メッセージの送信に失敗しました。');
        return;
      }

      commentInput.value = '';
      charCounter.textContent = `0/${maxCommentLength}`;
      if (data.message) {
        appendMessageItem(data.message, true);
      }
    } catch {
      showError('通信エラーのため送信を確認できませんでした。入力内容は保持されています。');
    } finally {
      sendMessageBtn.disabled = false;
      commentInput.focus();
    }
  });

  leaveRoomBtn.addEventListener('click', async () => {
    const tokenToRelease = currentSeatToken;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    sessionStorage.removeItem(storageKeyToken);
    currentSeatToken = '';

    try {
      if (tokenToRelease) {
        await fetch(`/api/chat/v2/rooms/${roomId}/leave`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seatToken: tokenToRelease }),
        });
      }
    } finally {
      window.location.href = '/chat/v2';
    }
  });

  // タブを閉じたときは sendBeacon で座席を解放
  window.addEventListener('pagehide', () => {
    if (!currentSeatToken) return;
    const blob = new Blob([JSON.stringify({ seatToken: currentSeatToken })], {
      type: 'application/json',
    });
    navigator.sendBeacon(`/api/chat/v2/rooms/${roomId}/leave`, blob);
  });

  setInterval(() => {
    if (!expiresAt || !remainingBadge) return;
    const text = formatRemaining(expiresAt);
    remainingBadge.textContent = text;
    if (text === '終了（期限満了）' && currentSeatToken) {
      exitToAuthGate('維持時間が満了したため、このルームは終了しました。');
    }
  }, 1000);
})();