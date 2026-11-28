// Settings (SettingsFragment: interface prefs) + the list's sort/filter menu (ListHabitsMenu).
import { app, setPref, rebuildModels } from './state.js';
import { h } from './util.js';

const ORDER_OPTS = [
  ['BY_POSITION', '手动'],
  ['BY_NAME_ASC', '按名称'],
  ['BY_COLOR_ASC', '按颜色'],
  ['BY_SCORE_DESC', '按分数'],
  ['BY_STATUS_ASC', '按状态'],
];

/** ListHabitsMenuBehavior.onSortBy*: picking the same order twice flips it (name/color/score/status). */
const FLIP = {
  BY_NAME_ASC: 'BY_NAME_DESC', BY_NAME_DESC: 'BY_NAME_ASC', BY_COLOR_ASC: 'BY_COLOR_DESC', BY_COLOR_DESC: 'BY_COLOR_ASC',
  BY_SCORE_DESC: 'BY_SCORE_ASC', BY_SCORE_ASC: 'BY_SCORE_DESC', BY_STATUS_ASC: 'BY_STATUS_DESC', BY_STATUS_DESC: 'BY_STATUS_ASC',
};

function toggle(label, key, desc, after) {
  const c = h('input', { type: 'checkbox', checked: !!app.prefs[key], 'data-pref': key });
  c.addEventListener('change', () => { setPref(key, c.checked); after?.(); });
  return h('label', { class: 'pref' }, h('span', { class: 'pref-text' }, h('strong', { text: label }), desc ? h('span', { class: 'muted', text: desc }) : null), c);
}

export function sortFilterMenu(onChange, startReorder) {
  const dlg = h('dialog', { class: 'dlg menu-dlg' });
  const group = (key) => (key.replace(/_(ASC|DESC)$/, ''));
  const orderBtns = ORDER_OPTS.map(([k, label]) => {
    const on = group(app.prefs.primaryOrder) === group(k);
    return h('button', {
      type: 'button', class: `menu-item${on ? ' on' : ''}`, 'data-order': k,
      text: on ? `${label} ✓` : label,
      title: k === 'BY_POSITION' ? '' : '再点一次反向排序',
      onclick: () => {
        let next = k;
        if (on && FLIP[app.prefs.primaryOrder]) next = FLIP[app.prefs.primaryOrder];
        if (next === 'BY_POSITION') setPref('secondaryOrder', 'BY_NAME_ASC');
        else setPref('secondaryOrder', app.prefs.primaryOrder);
        setPref('primaryOrder', next);
        dlg.close(); onChange();
      },
    });
  });
  dlg.append(
    h('div', { class: 'dlg-title', text: '排序' }), ...orderBtns,
    h('button', { type: 'button', class: 'menu-item', text: '调整顺序…', onclick: () => { dlg.close(); startReorder(); } }),
    h('div', { class: 'dlg-title', text: '筛选' }),
    h('label', { class: 'pref' }, h('span', { text: '隐藏已存档' }), checkbox(!app.prefs.showArchived, (v) => { setPref('showArchived', !v); onChange(); })),
    h('label', { class: 'pref' }, h('span', { text: '隐藏已完成' }), checkbox(!app.prefs.showCompleted, (v) => { setPref('showCompleted', !v); onChange(); })),
    h('div', { class: 'dlg-actions' }, h('span', { class: 'grow' }), h('button', { type: 'button', class: 'btn', text: '关闭', onclick: () => dlg.close() })));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg);
  dlg.showModal();
}

function checkbox(checked, onChange) {
  const c = h('input', { type: 'checkbox', checked });
  c.addEventListener('change', () => onChange(c.checked));
  return c;
}

export function renderSettings(root, { logout, resetCache, user }) {
  const recompute = () => rebuildModels();
  const fw = h('select', { 'aria-label': '一周的第一天' },
    h('option', { value: '0', text: '跟随系统' }),
    ...['周日', '周一', '周二', '周三', '周四', '周五', '周六'].map((n, i) => h('option', { value: String(i + 1), text: n })));
  fw.value = String(app.prefs.firstWeekday || 0);
  fw.addEventListener('change', () => { setPref('firstWeekday', Number(fw.value)); recompute(); });
  root.replaceChildren(h('div', { class: 'detail' },
    h('section', { class: 'card' }, h('h2', { class: 'card-title', text: '界面' }),
      toggle('短按切换', 'shortToggle', '点一下就打卡；长按打开备注和更多选项。关掉后与 App 默认一致：长按打卡，点一下打开选项。'),
      toggle('启用跳过天数功能', 'skipEnabled', '切换两次以添加跳过而不是复选标记。跳过将保持您的得分不变，且不会打破你的连续纪录。'),
      toggle('对丢失的数据显示问号', 'questionMarks', '区分无数据和未完成习惯的日期。要输入一个习惯未完成，请切换两次。'),
      toggle('逆序显示日期', 'reverse', '在主界面以相反的顺序显示日期。'),
      toggle('将一天延长到午夜后的几个小时', 'midnightDelay', '凌晨 3 点后再显示新的一天。', recompute),
      h('label', { class: 'pref' }, h('span', { class: 'pref-text' }, h('strong', { text: '一周的第一天' })), fw),
      h('p', { class: 'muted', text: '这些设置只保存在这个浏览器里，和手机 App 的设置互不影响。' })),
    h('section', { class: 'card' }, h('h2', { class: 'card-title', text: '账号' }),
      h('p', { class: 'muted', text: `当前登录：${user || '—'}` }),
      h('div', { class: 'form-actions left' },
        h('button', { type: 'button', class: 'btn', text: '清除本机缓存并重新同步', onclick: resetCache }),
        h('button', { type: 'button', class: 'btn danger', text: '退出登录', onclick: logout })))));
}
