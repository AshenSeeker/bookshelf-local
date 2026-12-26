// 书架前端：七页 + 全局常驻元素。零依赖，所有结果都带出处，缺位灰字占位。
const S = {
  page: 'home', state: null, slices: [], search: null, detail: null,
  parseMethod: '内置解析', condition: {}, text: '', forcedBuiltin: false,
  browse: { category: '', tags: [], status: 'any', require_rating: false, sort: 'site_heat' },
  recommendFilters: { category: '', tags_include: [], tags_exclude: [], status: 'any', require_rating: false },
};
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const gray = (v, fallback) => v && v !== '暂无评分' ? esc(v) : `<span class="gray">${esc(fallback)}</span>`;
const qs = (o) => Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(Array.isArray(v) ? v.join(',') : v)}`).join('&');

async function api(path, opts) {
  const r = await fetch(path, opts);
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

function setGlobal() {
  const st = S.state || {};
  $('snapshot-bar').textContent = st.snapshot_date
    ? `内容更新截止到 ${st.snapshot_date} 的书库`
    : '内容更新截止到 —— 的书库';
  $('parse-badge').textContent = S.parseMethod;
  for (const b of document.querySelectorAll('#nav button')) b.classList.toggle('on', b.dataset.page === S.page);
  const c = S.condition || {};
  const chips = [];
  if (c.query) chips.push(['关键词', c.query]);
  if (c.categories?.length) chips.push(['大类', c.categories.join('、')]);
  if (c.tags_include?.length) chips.push(['含标签', c.tags_include.join('、')]);
  if (c.tags_exclude?.length) chips.push(['排除', c.tags_exclude.join('、')]);
  if (c.status && c.status !== 'any') chips.push(['状态', c.status === 'ongoing' ? '连载' : '完本']);
  if (c.word_range?.length && (c.word_range[0] != null || c.word_range[1] != null)) chips.push(['字数', `${c.word_range[0] ?? '不限'}–${c.word_range[1] ?? '不限'}`]);
  if (c.require_rating) chips.push(['外部指标', '须有']);
  if (c.sort && c.sort !== 'relevance') chips.push(['偏好', c.sort]);
  $('capsule-row').innerHTML = chips.length
    ? chips.map(([k, v], i) => `<span class="capsule"><b>${esc(k)}：${esc(v)}</b><button data-drop="${i}" title="移除此条件">×</button></span>`).join('')
      + `<span class="capsule muted">条件就地可改 <button id="capsule-edit">编辑</button></span>`
    : '<span class="capsule muted">当前无筛选条件 · 可在页面输入并就地修改</span>';
  $('capsule-row').querySelectorAll('[data-drop]').forEach((b) => b.onclick = () => {
    const keys = ['query', 'categories', 'tags_include', 'tags_exclude', 'status', 'word_range', 'require_rating', 'sort'];
    const idx = Number(b.dataset.drop);
    const live = keys.filter((k) => {
      const v = c[k];
      return Array.isArray(v) ? v.length : (k === 'require_rating' ? v === true : k === 'status' ? v !== 'any' : Boolean(v));
    });
    const key = live[idx];
    if (!key) return;
    S.condition = { ...c, [key]: key === 'status' ? 'any' : key === 'require_rating' ? false : Array.isArray(c[key]) ? [] : '' };
    S.parseMethod = '手动条件';
    rerunSearch();
  });
  const edit = $('capsule-edit');
  if (edit) edit.onclick = () => { S.page = 'recommend'; render(); };
}

function cardHtml(c) {
  const tags = (c.tags ?? []).length ? c.tags.map((t) => `<span class="tag-chip">${esc(t)}</span>`).join('') : '<span class="gray">无标签</span>';
  const metric = (c.external_metrics ?? []).length ? c.external_metrics.map(esc).join(' · ') : '暂无评分';
  return `<article class="card">
    <h3 class="t"><a href="#" data-book="${esc(c.book_id)}">${esc(c.title)}</a></h3>
    <div class="f"><span class="k">作者</span><span>${gray(c.author, '作者未录')}</span></div>
    <div class="f"><span class="k">状态</span><span>${gray(c.status, '状态未录')}</span></div>
    <div class="f"><span class="k">大类</span><span><span class="cat-chip">${gray(c.category, '未分类')}</span></span></div>
    <div class="f"><span class="k">标签</span><span>${tags}</span></div>
    <div class="intro">${gray(c.intro, '暂无简介')}</div>
    <div class="metric ${metric === '暂无评分' ? 'gray' : ''}">${esc(metric)}</div>
    <div class="reason">命中依据：${esc((c.hit_reasons ?? ['命中大类']).join('、'))}</div>
    <div class="src">出处：<a href="${esc(c.source_url)}" target="_blank" rel="noopener">${esc(c.source_site || '来源站')}</a> · ${esc(c.snapshot_date)}</div>
  </article>`;
}
function bindCards(root) {
  root.querySelectorAll('[data-book]').forEach((a) => a.onclick = (e) => {
    e.preventDefault();
    S.page = 'detail';
    S.detail = { book_id: a.dataset.book, title: '', author: '' };
    render();
  });
}

function onboarding() {
  return `<section>
    <h1 class="loud">这个书架是空的</h1>
    <p class="sub">库由使用者自己建，不预置任何书目。三条路任选一条：</p>
    <div class="steps">
      <div class="step"><h3>用内置适配器自己抓</h3><p class="muted">goread.cc / 起点 / 番茄，按域名限速、带缓存，结构不匹配即停。</p><pre><code>node src/crawl.js --site goread.cc --max-pages 3</code></pre></div>
      <div class="step"><h3>导入自己的书单</h3><p class="muted">按 books 表字段准备的 JSON，导入时生成新快照日期。</p><pre><code>node src/crawl.js --import books.json</code></pre></div>
      <div class="step"><h3>载入带日期的快照包</h3><p class="muted">含 snapshot_date、books、external_metrics 的快照包。</p><pre><code>node src/crawl.js --load-snapshot snapshot.json</code></pre></div>
    </div>
    <button class="btn" id="start-btn">开始</button>
  </section>`;
}

function home() {
  const groups = S.slices ?? [];
  return `<section>
    <h1 class="loud">分类精选</h1>
    <p class="sub">按库内大类数生成，每类 5 本。${esc(S.state?.slice_basis || '')}</p>
    <div class="row" style="margin-bottom:22px">
      <input type="search" id="home-q" placeholder="按书名或作者查">
      <button class="btn" id="home-go">查书</button>
    </div>
    ${groups.length ? groups.map((g) => `<div class="section">
      <div class="section-head"><h2>${esc(g.category)}</h2><span class="basis">前五 · ${esc(g.basis)}</span></div>
      <div class="grid">${g.books.map(cardHtml).join('')}</div>
    </div>`).join('') : '<p class="empty">该快照还没生成精选切片，可到书库管理页重建。</p>'}
  </section>`;
}

function browse() {
  const b = S.browse, tags = Object.keys(S.state?.tag_dict ?? {});
  return `<section class="two">
    <aside class="side">
      <h2 style="font-size:15px">筛选</h2>
      <label>大类</label><select id="b-cat"><option value="">全部</option>${(S.state?.categories ?? []).map((x) => `<option ${b.category === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <label>标签</label><select id="b-tag"><option value="">全部</option>${tags.map((x) => `<option ${b.tags.includes(x) ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <label>状态</label><select id="b-status">
        <option value="any" ${b.status === 'any' ? 'selected' : ''}>不限</option>
        <option value="ongoing" ${b.status === 'ongoing' ? 'selected' : ''}>连载</option>
        <option value="completed" ${b.status === 'completed' ? 'selected' : ''}>完本</option></select>
      <label>外部指标</label><select id="b-metric">
        <option value="false" ${!b.require_rating ? 'selected' : ''}>不限</option>
        <option value="true" ${b.require_rating ? 'selected' : ''}>须有外部指标</option></select>
      <label>排序</label><select id="b-sort">
        <option value="site_heat" ${b.sort === 'site_heat' ? 'selected' : ''}>站内热度</option>
        <option value="external_rating" ${b.sort === 'external_rating' ? 'selected' : ''}>外部指标</option>
        <option value="title" ${b.sort === 'title' ? 'selected' : ''}>书名</option></select>
      <div class="row" style="margin-top:14px"><button class="btn" id="b-apply">应用</button><button class="btn plain" id="b-reset">重置</button></div>
    </aside>
    <div>
      <h1>分类 / 标签浏览</h1>
      <p class="sub">只显示归一化后的有效标签；排序只有三档，不给综合排序。</p>
      ${S.search ? resultList(S.search) : '<p class="empty">点「应用」开始浏览。</p>'}
    </div>
  </section>`;
}

function resultList(r) {
  const rel = (r.relaxations ?? []).map((x) => `<li>${esc(x.description)}</li>`).join('');
  return `${rel ? `<div class="note">条件过严，已逐级放宽：<ul style="margin:4px 0 0">${rel}</ul></div>` : ''}
    <p class="sub">共 ${r.total} 本 · 快照 ${esc(r.snapshot_date)}</p>
    <div class="list">${(r.cards ?? []).map(cardHtml).join('') || '<p class="empty">没有符合条件的书。</p>'}</div>`;
}

function results() {
  const r = S.search;
  return `<section>
    <h1>检索结果</h1>
    <p class="sub">条件胶囊在上方就地可改；卡片字段顺序固定，缺失原位灰字占位。</p>
    ${r ? resultList(r) : '<p class="empty">还没有查询条件。可到首页搜索或推荐页输入一句话。</p>'}
  </section>`;
}

function detail() {
  const d = S.detail;
  if (!d) return `<section><h1>书籍详情</h1><p class="empty">从任意卡片点进一本书，或按书名查。</p>
    <div class="row"><input type="text" id="d-title" placeholder="书名"><input type="text" id="d-author" placeholder="作者（用于同名消歧）"><button class="btn" id="d-go">查</button></div></section>`;
  if (!d.matched) return `<section><h1>书籍详情</h1><div class="note">${esc(d.message || '书名未精确命中')}</div>
    <div class="list">${(d.candidates ?? []).map((c) => `<div class="card"><h3 class="t"><a href="#" data-book="${esc(c.book_id)}">${esc(c.title)}</a></h3><div class="f">${esc(c.author)}</div><div class="f">${esc(c.source_site)}</div></div>`).join('')}</div></section>`;
  const b = d.book, m = d.metrics ?? [];
  return `<section>
    <h1>${esc(b.title)}</h1>
    <p class="sub">${gray(b.author, '作者未录')} · ${gray(b.category, '未分类')} · ${gray(b.status, '状态未录')} · ${esc(b.source_site)} · 快照 ${esc(d.snapshot_date)}</p>
    <div class="row" style="margin-bottom:14px">${(b.aliases ?? []).map((a) => `<span class="tag-chip">${esc(a)}</span>`).join('')}${(b.tags ?? []).map((t) => `<span class="cat-chip">${esc(t)}</span>`).join('')}</div>
    <p>${gray(b.intro, '暂无简介')}</p>
    <p class="row">出处：<a href="${esc(b.source_url)}" target="_blank" rel="noopener">${esc(b.source_url)}</a></p>
    ${d.ambiguous ? `<div class="note">同名歧义：当前按作者消歧，匹配置信度 ${Math.round((d.confidence ?? 0) * 100)}%。</div>` : ''}
    <div class="section"><div class="section-head"><h2>外部指标明细</h2><span class="basis">按平台逐项列出 · 不换算</span></div>
      ${m.length ? `<table><thead><tr><th>平台</th><th>指标</th><th>原始值</th><th>满分</th><th>计数人数</th><th>榜名</th><th>抓取日期</th><th>匹配置信度</th></tr></thead><tbody>
        ${m.map((x) => `<tr><td>${esc(x.platform)}</td><td>${esc(x.metric_type)}</td><td>${esc(x.display || x.raw_text ?? x.raw_value)}</td><td>${gray(x.full_score, '—')}</td><td>${gray(x.rater_count, '—')}</td><td>${gray(x.rank_name, '—')}</td><td>${gray(x.fetched_date, '—')}</td><td>${x.match_confidence != null ? Math.round(x.match_confidence * 100) + '%' : '<span class="gray">—</span>'}</td></tr>`).join('')}
      </tbody></table>` : `<p class="notice"><span class="gray">暂无评分</span> · 可运行指标补齐</p>`}
    </div>
    <div class="section"><div class="section-head"><h2>相似作品</h2><span class="basis">共享标签或简介用词相近</span></div>
      <div class="grid">${(d.similar ?? []).map(cardHtml).join('') || '<p class="empty">暂无相似作品</p>'}</div>
    </div>
  </section>`;
}

function recommend() {
  const f = S.recommendFilters, tags = Object.keys(S.state?.tag_dict ?? {});
  const exp = S.search ? buildExportArgs() : null;
  return `<section>
    <h1>推荐</h1>
    <p class="sub">两种入口并排：筛选式与一句话式。解析方式标识见右上角，布局不随解析方式变化。</p>
    <div class="two">
      <aside class="side">
        <h2 style="font-size:15px">筛选式</h2>
        <label>大类</label><select id="r-cat"><option value="">全部</option>${(S.state?.categories ?? []).map((x) => `<option ${f.category === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
        <label>包含标签</label><select id="r-inc"><option value="">全部</option>${tags.map((x) => `<option ${f.tags_include.includes(x) ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
        <label>排除标签</label><select id="r-exc"><option value="">全部</option>${tags.map((x) => `<option ${f.tags_exclude.includes(x) ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
        <label>状态</label><select id="r-status"><option value="any">不限</option><option value="ongoing" ${f.status === 'ongoing' ? 'selected' : ''}>连载</option><option value="completed" ${f.status === 'completed' ? 'selected' : ''}>完本</option></select>
        <label>外部指标</label><select id="r-metric"><option value="false">不限</option><option value="true" ${f.require_rating ? 'selected' : ''}>须有外部指标</option></select>
        <div class="row" style="margin-top:14px"><button class="btn" id="r-apply">按筛选推荐</button></div>
      </aside>
      <div>
        <div class="row"><input type="text" id="r-text" style="flex:1" placeholder="一句话，如：不要系统流，克苏鲁，完本"><button class="btn" id="r-nl">解析并推荐</button></div>
        <div class="row" style="margin:10px 0 18px"><label class="muted" style="font-size:12px"><input type="checkbox" id="r-force-builtin" ${S.forcedBuiltin ? 'checked' : ''}> 强制内置解析（离线 / 模型掉线时覆盖）</label></div>
        ${S.search ? resultList(S.search) : '<p class="empty">输入一句话或点左侧筛选开始。</p>'}
        ${exp ? `<div class="section"><div class="section-head"><h2>复制为 Agent 查询</h2><button class="btn plain" id="r-copy">复制</button></div><pre><code>${esc(JSON.stringify(exp, null, 2))}</code></pre></div>` : ''}
      </div>
    </div>
  </section>`;
}

function buildExportArgs() {
  const c = S.search?.condition ?? S.condition ?? {};
  return { parse_method: S.parseMethod, snapshot_date: S.state?.snapshot_date, tool: 'book_recommend', arguments: { ...c, snapshot_date: S.state?.snapshot_date } };
}

function manage() {
  const snaps = S.state?.snapshots ?? [];
  return `<section>
    <h1>书库管理</h1>
    <p class="sub">快照是本库的离线时点；切换即改变全站显示口径。</p>
    <table><thead><tr><th>快照日期</th><th>本数</th><th>外部指标覆盖率</th><th>精选切片</th><th>来源</th><th>操作</th></tr></thead><tbody>
      ${snaps.map((s) => `<tr><td>${esc(s.snapshot_date)}</td><td>${esc(s.book_count)}</td><td>${(s.metric_coverage * 100).toFixed(1)}%</td><td>${s.slices_ready ? '已生成' : '<span class="gray">未生成</span>'}</td><td>${esc(s.source)}</td><td><button class="btn plain" data-activate="${esc(s.snapshot_date)}">${s.snapshot_date === S.state.snapshot_date ? '当前' : '切换'}</button></td></tr>`).join('') || '<tr><td colspan="6" class="gray">暂无快照</td></tr>'}
    </tbody></table>
    <div class="section"><h2>重建与抓取</h2>
      <div class="row"><button class="btn" id="m-rebuild">重新生成离线精选切片</button></div>
      <p class="sub" style="margin-top:12px">限速设置（毫秒/域名）：<input type="text" id="m-rate" value="1200" style="min-width:90px"> <button class="btn plain" id="m-save-rate">保存</button></p>
      <div class="notice">
        <p>抓取命令（按域名单并发限速、带缓存；结构不匹配或检测到字体混淆即停）：</p>
        <pre><code>node src/crawl.js --site goread.cc --max-pages 3 --rate-ms 1200
node src/crawl.js --site qidian --max-pages 3
node src/crawl.js --site fanqie --max-pages 2
node src/crawl.js --import books.json
node src/crawl.js --load-snapshot snapshot.json</code></pre>
        <p class="muted">指标补齐来源优先级：月票 &gt; 榜单 &gt; 收藏/粉丝 &gt; 在读人数 &gt; 评分 &gt; 推荐票；全缺记「暂无评分」，不补假分。</p>
      </div>
    </div>
  </section>`;
}

async function rerunSearch() {
  const c = S.condition || {};
  const params = qs({ ...c, parse_method: S.parseMethod, text: S.text || undefined });
  const r = await api(`/api/search?${params}`);
  S.search = r;
  S.parseMethod = r.parse_method;
  if (S.page === 'results' || S.page === 'browse' || S.page === 'recommend') render();
}

async function render() {
  if (!S.state) S.state = await api('/api/state');
  S.page = S.state.has_books ? S.page : 'onboarding';
  setGlobal();
  const main = $('main');
  const map = { onboarding, home, browse, results, detail, recommend, manage };
  main.innerHTML = (map[S.page] || home)();
  bindCards(main);

  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('start-btn', () => location.reload());
  on('home-go', async () => {
    const q = $('home-q').value.trim();
    S.text = q; S.condition = q ? { query: q } : {};
    S.parseMethod = '内置解析';
    S.page = 'results';
    await rerunSearch();
  });
  on('b-apply', async () => {
    const b = S.browse;
    b.category = $('b-cat').value;
    const tag = $('b-tag').value;
    b.tags = tag ? [tag] : [];
    b.status = $('b-status').value;
    b.require_rating = $('b-metric').value === 'true';
    b.sort = $('b-sort').value;
    S.condition = { categories: b.category ? [b.category] : [], tags_include: b.tags, status: b.status, require_rating: b.require_rating, sort: b.sort };
    S.parseMethod = '手动条件';
    S.page = 'browse';
    await rerunSearch();
  });
  on('b-reset', () => { S.browse = { category: '', tags: [], status: 'any', require_rating: false, sort: 'site_heat' }; S.search = null; S.condition = {}; S.parseMethod = '内置解析'; render(); });
  on('r-apply', async () => {
    const f = S.recommendFilters;
    f.category = $('r-cat').value;
    const i = $('r-inc').value, e = $('r-exc').value;
    f.tags_include = i ? [i] : []; f.tags_exclude = e ? [e] : [];
    f.status = $('r-status').value; f.require_rating = $('r-metric').value === 'true';
    S.condition = { categories: f.category ? [f.category] : [], ...f };
    S.parseMethod = '手动条件'; S.text = '';
    await rerunSearch();
  });
  on('r-nl', async () => {
    S.text = $('r-text').value.trim();
    S.forcedBuiltin = $('r-force-builtin').checked;
    S.condition = {};
    S.parseMethod = S.forcedBuiltin ? '内置解析' : (S.state?.mcp_connected ? '模型解析' : '内置解析');
    S.page = 'recommend';
    await rerunSearch();
  });
  on('r-copy', async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(buildExportArgs(), null, 2)); $('r-copy').textContent = '已复制'; } catch { $('r-copy').textContent = '请手动复制下方'; }
  });
  on('d-go', async () => {
    S.detail = { title: $('d-title').value.trim(), author: $('d-author').value.trim() };
    S.detail = await api(`/api/book?${qs(S.detail)}`);
    render();
  });
  on('m-rebuild', async () => { await api('/api/slices/rebuild', { method: 'POST' }); S.state = await api('/api/state'); render(); });
  on('m-save-rate', () => { const v = Number($('m-rate').value) || 1200; localStorage.setItem('bookshelf_rate_ms', String(v)); $('m-save-rate').textContent = '已保存'; });
  main.querySelectorAll('[data-activate]').forEach((b) => b.onclick = async () => {
    await api('/api/snapshot/activate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ snapshot_date: b.dataset.activate }) });
    S.state = await api('/api/state'); S.slices = []; S.search = null; S.detail = null; render();
  });
  if ($('m-rate')) $('m-rate').value = localStorage.getItem('bookshelf_rate_ms') || '1200';
}

for (const b of document.querySelectorAll('#nav button')) b.onclick = async () => {
  S.page = b.dataset.page;
  if (S.page === 'home' && !S.slices.length && S.state?.snapshot_date) {
    S.slices = (await api(`/api/slices?${qs({})}`)).slices;
  }
  if (S.page === 'detail') S.detail = null;
  render();
};
(async () => {
  try {
    S.state = await api('/api/state');
    if (S.state.snapshot_date) S.slices = (await api('/api/slices')).slices;
    await render();
  } catch (e) { $('main').innerHTML = `<div class="notice">加载失败：${esc(e.message)}</div>`; }
})();
