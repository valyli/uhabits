// "连接手机": list / create / revoke device tokens; show the pair link as a button + QR code.
import qrcode from './vendor/qrcode.js';
import { h, s, relTime } from './util.js';
import { confirmDialog } from './dialogs.js';

export function qrSvg(text, size = 220) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const margin = 4;
  const total = n + 2 * margin;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + margin},${r + margin}h1v1h-1z`;
  }
  return s('svg', { viewBox: `0 0 ${total} ${total}`, width: size, height: size, class: 'qr', role: 'img', 'aria-label': '配对二维码', 'shape-rendering': 'crispEdges' },
    s('rect', { width: total, height: total, fill: '#FFFFFF' }), s('path', { d, fill: '#000000' }));
}

const fmtTs = (ms) => {
  if (!ms) return '—';
  const t = new Date(ms);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};

export async function renderDevices(root, api) {
  const listBox = h('div', { class: 'devices' }, h('p', { class: 'card-hint', text: '加载中…' }));
  const pairBox = h('div', { class: 'pair', hidden: true });
  const msg = h('p', { class: 'form-error', role: 'alert' });
  const nameInput = h('input', { type: 'text', maxlength: 60, placeholder: '我的手机', 'aria-label': '设备名' });
  const isPhone = /Android|iPhone|iPad/i.test(navigator.userAgent);

  const load = async () => {
    try {
      const { devices } = await api('GET', '/devices');
      devices.sort((a, b) => b.createdAt - a.createdAt);
      listBox.replaceChildren(...(devices.length ? devices.map((d) => h('div', { class: 'device', 'data-id': d.id },
        h('div', { class: 'device-info' },
          h('strong', { text: d.name }),
          h('span', { class: 'muted', text: `连接于 ${fmtTs(d.createdAt)} · 最近同步 ${d.lastSeenAt ? relTime(d.lastSeenAt) : '还没有'}` })),
        h('button', { type: 'button', class: 'btn small danger', text: '断开', onclick: async () => {
          if (!(await confirmDialog(`断开「${d.name}」？这台手机之后就不能再同步，需要重新连接。`, '断开', true))) return;
          try { await api('DELETE', `/devices/${d.id}`); await load(); } catch (e) { msg.textContent = e.message; }
        } })))
        : [h('p', { class: 'card-hint', text: '还没有连接的手机。' })]));
    } catch (e) {
      listBox.replaceChildren(h('p', { class: 'form-error', text: e.message }));
    }
  };

  const create = async () => {
    msg.textContent = '';
    try {
      const r = await api('POST', '/devices', { name: nameInput.value.trim() || '我的手机' });
      const copyBtn = h('button', { type: 'button', class: 'btn', text: '复制链接' });
      copyBtn.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(r.pairUrl); copyBtn.textContent = '已复制'; } catch { copyBtn.textContent = '复制失败，请长按下面的链接'; }
        setTimeout(() => { copyBtn.textContent = '复制链接'; }, 2000);
      });
      pairBox.replaceChildren(
        h('a', { class: 'btn primary big', href: r.pairUrl, text: '在 Loop 中打开' }),
        h('p', { class: 'card-hint', text: isPhone ? '在手机上：直接点上面的按钮，Loop 会自动完成连接。' : '在电脑上：用手机相机扫下面的二维码，再用 Loop 打开。' }),
        qrSvg(r.pairUrl),
        h('div', { class: 'pair-actions' }, copyBtn),
        h('code', { class: 'pair-url', text: r.pairUrl }),
        h('p', { class: 'muted', text: '这个链接含有设备令牌，只显示这一次，别发给别人。' }));
      pairBox.hidden = false;
      nameInput.value = '';
      await load();
    } catch (e) {
      msg.textContent = e.message;
    }
  };

  root.replaceChildren(h('div', { class: 'detail' },
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: '连接手机' }),
      h('p', { class: 'lead', text: '新建一个连接，然后在手机上用 Loop 打开配对链接，手机和网页就会自动同步。不用的手机可以随时断开。' }),
      h('div', { class: 'inline-form' }, nameInput, h('button', { type: 'button', class: 'btn primary', text: '新建连接', onclick: create })),
      msg, pairBox),
    h('section', { class: 'card' }, h('h2', { class: 'card-title', text: '已连接的手机' }), listBox)));
  await load();
}
