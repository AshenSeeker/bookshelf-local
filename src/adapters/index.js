import * as goread from './goread.js';
import * as qidian from './qidian.js';
import * as fanqie from './fanqie.js';

export const ADAPTERS = {
  'goread.cc': goread,
  goread,
  qidian,
  '起点': qidian,
  fanqie,
  '番茄': fanqie,
};

export function getAdapter(name) {
  const a = ADAPTERS[name];
  if (!a) throw new Error(`未知站点适配器：${name}（可选 goread.cc / qidian / fanqie）`);
  return a;
}

export function listAdapters() {
  return [
    { id: 'goread.cc', name: 'goread.cc', base: goread.base, categories: '8 大类（页面动态发现）', notes: '?orderby=views 只有位次、无绝对值' },
    { id: 'qidian', name: '起点', base: qidian.base, categories: qidian.CATEGORIES.join(' / '), notes: '月票 / 推荐票 / 榜位 / 字数 / 标签' },
    { id: 'fanqie', name: '番茄', base: fanqie.base, categories: '页面动态发现', notes: '在读人数 / 有门槛评分；列表页有字体混淆检测' },
  ];
}
