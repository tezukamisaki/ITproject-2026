(() => {
  const container = document.getElementById('chatV2Lobby');
  const maxRooms = Number(container?.dataset.maxRooms || 5);
  const maxSeats = Number(container?.dataset.maxSeats || 5);
  const minPasswordLength = Number(container?.dataset.minPasswordLength || 4);
  const maxPasswordLength = Number(container?.dataset.maxPasswordLength || 50);
  const minDuration = Number(container?.dataset.minDuration || 1);
  const maxDuration = Number(container?.dataset.maxDuration || 60);

  const errorBanner = document.getElementById('errorBanner');
  const successBanner = document.getElementById('successBanner');
  const roomCountBadge = document.getElementById('roomCountBadge');
  const createForm = document.getElementById('createRoomForm');
  const roomNameInput = document.getElementById('roomName');
  const passwordInput = document.getElementById('roomPassword');
  const durationInput = document.getElementById('durationMinutes');
  const createButton = document.getElementById('createButton');
  const refreshButton = document.getElementById('refreshButton');
  const roomList = document.getElementById('roomList');
  const adminKeyInput = document.getElementById('adminKeyInput');

  function showError(message) {
    errorBanner.textContent = message;
    errorBanner.classList.add('visible');
    successBanner.classList.remove('visible');
  }

  function showSuccess(message) {
    successBanner.textContent = message;
    successBanner.classList.add('visible');
    errorBanner.classList.remove('visible');
  }

  function clearMessages() {
    errorBanner.classList.remove('visible');
    successBanner.classList.remove('visible');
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

  function renderRooms(rooms) {
    roomCountBadge.textContent = `開催中: ${rooms.length} / ${maxRooms}部屋`;
    roomList.innerHTML = '';

    if (rooms.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-state';
      li.textContent = '現在開催中のルームはありません。上のフォームから作成できます。';
      roomList.appendChild(li);
      return;
    }

    rooms.forEach((room) => {
      const seated = Number(room.seatedCount || 0);
      const isFull = seated >= maxSeats;

      const li = document.createElement('li');
      li.className = 'room-card';
      li.dataset.roomId = String(room.id);
      li.dataset.expiresAt = room.expiresAt;

      const infoDiv = document.createElement('div');
      const titleDiv = document.createElement('div');
      titleDiv.className = 'room-title';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = room.name;
      titleDiv.appendChild(nameSpan);

      const lockSpan = document.createElement('span');
      lockSpan.className = 'lock-tag';
      lockSpan.textContent = 'パスワード必須';
      titleDiv.appendChild(lockSpan);

      const seatSpan = document.createElement('span');
      seatSpan.className = isFull ? 'seat-tag full' : 'seat-tag';
      seatSpan.textContent = `${isFull ? '満席' : '着席'}: ${seated} / ${maxSeats}人`;
      titleDiv.appendChild(seatSpan);

      const metaDiv = document.createElement('div');
      metaDiv.className = 'room-meta';

      const durSpan = document.createElement('span');
      durSpan.textContent = `維持時間: ${room.durationMinutes}分`;

      const remSpan = document.createElement('span');
      remSpan.className = 'remaining-time';
      remSpan.textContent = formatRemaining(room.expiresAt);

      metaDiv.appendChild(durSpan);
      metaDiv.appendChild(remSpan);
      infoDiv.appendChild(titleDiv);
      infoDiv.appendChild(metaDiv);

      const actionsDiv = document.createElement('div');
      actionsDiv.className = 'room-actions';

      if (isFull) {
        const fullBtn = document.createElement('button');
        fullBtn.type = 'button';
        fullBtn.className = 'btn btn-full';
        fullBtn.disabled = true;
        fullBtn.textContent = `満席（${maxSeats}/${maxSeats}）`;
        actionsDiv.appendChild(fullBtn);
      } else {
        const joinLink = document.createElement('a');
        joinLink.href = `/chat/v2/rooms/${room.id}`;
        joinLink.className = 'btn';
        joinLink.textContent = '入室する';
        actionsDiv.appendChild(joinLink);
      }

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'btn btn-danger admin-close-btn';
      closeBtn.dataset.roomId = String(room.id);
      closeBtn.dataset.roomName = room.name;
      closeBtn.textContent = '強制終了';
      actionsDiv.appendChild(closeBtn);

      li.appendChild(infoDiv);
      li.appendChild(actionsDiv);

      roomList.appendChild(li);
    });
  }

  async function fetchRooms(silent = false) {
    try {
      const res = await fetch('/api/chat/v2/rooms');
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (!silent) showError(data.message || 'ルーム一覧の取得に失敗しました。');
        return;
      }
      renderRooms(data.rooms);
    } catch {
      if (!silent) showError('通信エラーが発生しました。ネットワーク接続を確認してください。');
    }
  }

  roomList.addEventListener('click', async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const btn = target.closest('.admin-close-btn');
    if (!btn) return;

    clearMessages();
    const roomId = Number(btn.dataset.roomId);
    const roomName = btn.dataset.roomName || '';
    const adminKey = adminKeyInput ? adminKeyInput.value : '';

    if (!adminKey.trim()) {
      showError('下部の「管理者操作（ルーム強制終了）」を開いて管理者キーを入力してください。');
      return;
    }

    if (!window.confirm(`ルーム「${roomName}」を強制終了しますか？`)) {
      return;
    }

    btn.disabled = true;
    try {
      const res = await fetch(`/api/chat/v2/admin/rooms/${roomId}/close`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-key': adminKey,
        },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showError(data.message || '強制終了に失敗しました。');
        return;
      }
      showSuccess(data.message || 'ルームを強制終了しました。');
      await fetchRooms(true);
    } catch {
      showError('通信エラーが発生しました。');
    } finally {
      btn.disabled = false;
    }
  });

  createForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearMessages();

    const name = roomNameInput.value;
    const password = passwordInput.value;
    const durationRaw = durationInput.value;

    if (!name.trim()) {
      showError('ルーム名を入力してください。');
      return;
    }
    if (!password.trim()) {
      showError('パスワードを入力してください（空白のみは不可）。');
      return;
    }
    const passLen = Array.from(password).length;
    if (passLen < minPasswordLength || passLen > maxPasswordLength) {
      showError(`パスワードは${minPasswordLength}〜${maxPasswordLength}文字で入力してください。`);
      return;
    }
    const durationNum = durationRaw.trim() === '' ? NaN : Number(durationRaw);
    if (!Number.isInteger(durationNum) || durationNum < minDuration || durationNum > maxDuration) {
      showError(`維持時間は${minDuration}〜${maxDuration}分の整数で入力してください。`);
      return;
    }

    createButton.disabled = true;
    try {
      const res = await fetch('/api/chat/v2/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          password,
          durationMinutes: durationNum,
        }),
      });
      const data = await res.json();

      if (!res.ok || !data.ok) {
        showError(data.message || 'ルームの作成に失敗しました。');
        return;
      }

      roomNameInput.value = '';
      passwordInput.value = '';
      showSuccess(`ルーム「${data.room.name}」を作成しました。`);
      await fetchRooms(true);
    } catch {
      showError('通信エラーのため保存を確認できませんでした。入力内容は保持されています。');
    } finally {
      createButton.disabled = false;
    }
  });

  refreshButton.addEventListener('click', () => {
    clearMessages();
    fetchRooms(false);
  });

  setInterval(() => {
    let hasExpired = false;
    document.querySelectorAll('.room-card').forEach((card) => {
      const expiresAt = card.dataset.expiresAt;
      const remEl = card.querySelector('.remaining-time');
      if (!expiresAt || !remEl) return;
      const text = formatRemaining(expiresAt);
      remEl.textContent = text;
      if (text === '終了（期限満了）') {
        hasExpired = true;
      }
    });
    if (hasExpired) {
      fetchRooms(true);
    }
  }, 1000);
})();