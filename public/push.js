function applicationKey(value) {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

export function setupPush({ api, publicUrl = '' }) {
  const dialog = document.getElementById('push-settings');
  const toggle = document.getElementById('push-enabled');
  const test = document.getElementById('push-test');
  const status = document.getElementById('push-status');
  const address = document.getElementById('push-address');
  let registration;
  let subscription;
  let id;
  let publicKey;
  let serverSubscribed = false;
  let busy = false;
  let refreshing = false;
  let poll;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const supported = isSecureContext && 'serviceWorker' in navigator
    && 'PushManager' in window && 'Notification' in window && (!ios || standalone);

  if (publicUrl && location.protocol !== 'https:') {
    address.href = publicUrl;
    address.textContent = publicUrl;
    address.hidden = false;
  }
  const unsupportedMessage = !isSecureContext ? '请使用 HTTPS 地址'
    : ios && !standalone ? '请先通过 Safari 添加到主屏幕，再从主屏幕打开'
      : '此浏览器不支持系统推送';

  function time(at) {
    return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function controls() {
    toggle.disabled = busy || !supported || !publicKey || Notification.permission === 'denied';
    toggle.checked = Boolean(subscription && id && serverSubscribed);
    test.disabled = busy || !subscription || !id;
  }

  async function refresh() {
    if (busy || refreshing) return;
    if (!supported) { status.textContent = unsupportedMessage; controls(); return; }
    if (Notification.permission === 'denied') {
      status.textContent = '通知权限已关闭，请在 iPhone 设置中允许通知';
      controls();
      return;
    }
    refreshing = true;
    try {
      registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      registration = await navigator.serviceWorker.ready;
      subscription = await registration.pushManager.getSubscription();
      if (subscription && !id) {
        const saved = await api('/api/push/subscribe', {
          method: 'POST', body: JSON.stringify({ subscription: subscription.toJSON() }),
        });
        id = saved.id;
      } else if (!subscription) id = null;
      const state = await api(`/api/push/status${id ? `?id=${encodeURIComponent(id)}` : ''}`);
      publicKey = state.publicKey;
      serverSubscribed = state.subscribed;
      if (state.device?.error) status.textContent = '推送暂未成功，后台会自动重试';
      else if (subscription && !serverSubscribed) status.textContent = '订阅已失效，请重新开启通知';
      else if (state.device?.receivedAt) status.textContent = `${time(state.device.receivedAt)} 手机已确认显示${state.device.lastSent?.kind === 'test' ? '测试通知' : '通知'}`;
      else if (state.device?.lastSent?.status === 'accepted') {
        const sent = state.device.lastSent;
        status.textContent = Date.now() - sent.at > 90000
          ? `${time(sent.at)} 推送服务已接收，手机尚未确认显示；请检查 Herdr 的通知与专注模式设置`
          : `${time(sent.at)} 推送服务已接收，等待手机确认显示`;
      }
      else status.textContent = id ? '通知已开启' : '通知未开启';
      controls();
    } catch { status.textContent = '通知服务暂不可用'; controls(); }
    finally { refreshing = false; }
  }

  document.getElementById('push-open').addEventListener('click', () => {
    dialog.showModal();
    refresh();
    clearInterval(poll);
    poll = setInterval(() => { if (!busy) refresh(); }, 5000);
  });
  document.getElementById('push-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => clearInterval(poll));
  toggle.addEventListener('change', async () => {
    if (busy || refreshing) { controls(); return; }
    const enabled = toggle.checked;
    busy = true;
    controls();
    try {
      if (enabled) {
        // Invoke from the tap handler before any network/registration awaits.
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('permission_denied');
        registration ??= await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        registration = await navigator.serviceWorker.ready;
        if (subscription && !serverSubscribed) {
          await subscription.unsubscribe();
          subscription = null;
        }
        subscription = await registration.pushManager.getSubscription()
          ?? await registration.pushManager.subscribe({
            userVisibleOnly: true, applicationServerKey: applicationKey(publicKey),
          });
        id = (await api('/api/push/subscribe', {
          method: 'POST', body: JSON.stringify({ subscription: subscription.toJSON() }),
        })).id;
        serverSubscribed = true;
        status.textContent = '通知已开启';
      } else {
        if (id) await api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ id }) });
        if (subscription) await subscription.unsubscribe();
        subscription = null;
        id = null;
        serverSubscribed = false;
        status.textContent = '通知已关闭';
      }
    } catch (error) {
      status.textContent = error.message === 'permission_denied' ? '尚未获得通知权限' : '操作未完成，请重试';
    } finally { busy = false; controls(); }
  });
  test.addEventListener('click', async () => {
    if (busy || !id) return;
    busy = true;
    controls();
    try {
      await api('/api/push/test', { method: 'POST', body: JSON.stringify({ id }) });
      status.textContent = '推送服务已接收，等待设备回执';
    } catch { status.textContent = '测试通知未发送成功，请稍后重试'; }
    finally { busy = false; controls(); }
  });
  if (supported) refresh();
  else { status.textContent = unsupportedMessage; controls(); }
}
