(() => {
  const appEl = document.getElementById('chatApp');
  const statusBadge = document.getElementById('statusBadge');
  const errorBanner = document.getElementById('errorBanner');
  const messageList = document.getElementById('messageList');
  const chatForm = document.getElementById('chatForm');
  const userNameInput = document.getElementById('userName');
  const commentInput = document.getElementById('comment');
  const sendButton = document.getElementById('sendButton');

  const maxSeats = Number(appEl?.dataset.maxSeats || 5);
  const roomId = 'default';

  let seatToken = null;
  let heartbeatTimer = null;
  const renderedIds = new Set();

  function setStatus(text) {
    statusBadge.textContent = text;
  }

  function showError(message) {
    if (!message) {
      errorBanner.textContent = '';
      errorBanner.classList.remove('visible');
      return;
    }
    errorBanner.textContent = message;
    errorBanner.classList.add('visible');
  }

  function formatTime(isoString) {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ja-JP', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function appendMessage(msg) {
    if (!msg || renderedIds.has(msg.id)) return;
    renderedIds.add(msg.id);

    const li = document.createElement('li');
    li.className = 'message-item';

    const meta = document.createElement('div');
    meta.className = 'message-meta';

    const userSpan = document.createElement('span');
    userSpan.className = 'message-user';
    userSpan.textContent = msg.userName;

    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatTime(msg.createdAt);

    meta.appendChild(userSpan);
    meta.appendChild(timeSpan);

    const body = document.createElement('p');
    body.className = 'message-body';
    body.textContent = msg.comment;

    li.appendChild(meta);
    li.appendChild(body);
    messageList.appendChild(li);

    messageList.scrollTop = messageList.scrollHeight;
  }

  function startHeartbeat(socket) {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => {
      if (!socket.connected || !seatToken) return;
      socket.emit('chat:heartbeat', (res) => {
        if (!res?.ok) {
          seatToken = null;
          sendButton.disabled = true;
          setStatus('入室切れ');
          showError('入室状態が切れました。ページを再読み込みしてください。');
          stopHeartbeat();
        }
      });
    }, 15000);
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  const socket = io({
    transports: ['websocket'],
  });

  function joinRoom() {
    setStatus('入室中...');
    sendButton.disabled = true;

    socket.emit('chat:join', { roomId }, (res) => {
      if (!res?.ok) {
        seatToken = null;
        sendButton.disabled = true;
        setStatus(res?.code === 'ROOM_FULL' ? '満席' : '入室失敗');
        showError(res?.message || '入室に失敗しました。');
        return;
      }

      seatToken = res.seatToken;
      showError('');
      setStatus(`入室中（上限${maxSeats}人）`);
      sendButton.disabled = false;

      if (Array.isArray(res.messages)) {
        res.messages.forEach(appendMessage);
      }

      startHeartbeat(socket);
    });
  }

  socket.on('connect', () => {
    joinRoom();
  });

  socket.on('chat:message', (msg) => {
    appendMessage(msg);
  });

  socket.on('disconnect', () => {
    seatToken = null;
    sendButton.disabled = true;
    stopHeartbeat();
    setStatus('切断されました');
  });

  socket.on('connect_error', () => {
    sendButton.disabled = true;
    setStatus('接続エラー');
    showError('サーバーに接続できませんでした。再接続を試みています...');
  });

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!seatToken) {
      showError('入室できていません。ページを再読み込みしてください。');
      return;
    }

    const userName = userNameInput.value.trim();
    const comment = commentInput.value.trim();
    if (!userName || !comment) {
      showError('ユーザー名とコメントを入力してください。');
      return;
    }

    sendButton.disabled = true;
    showError('');

    socket.emit(
      'chat:post',
      { roomId, seatToken, userName, comment },
      (res) => {
        sendButton.disabled = !seatToken;
        if (!res?.ok) {
          showError(res?.message || '送信に失敗しました。');
          if (res?.code === 'SEAT_EXPIRED') {
            seatToken = null;
            sendButton.disabled = true;
            setStatus('入室切れ');
          }
          return;
        }
        commentInput.value = '';
        commentInput.focus();
      }
    );
  });
})();