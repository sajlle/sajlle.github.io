(function () {
  "use strict";

  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));
  const fmt = n => Number(n || 0).toLocaleString("zh-CN");
  const esc = s => String(s || "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  }[c]));

  const ROLE_LABELS = {
    actual_dialogue: { label: "实际对话", color: "#555B87" },
    engineering_collab: { label: "工程协作", color: "#447A64" },
    fictional_role: { label: "虚构角色", color: "#C47451" },
    corporate_satire: { label: "企业讽刺", color: "#A97A39" }
  };

  let DATA = null;
  let DOMAIN_MAP = {};

  const state = {
    ringTheme: "all",
    ringMonth: "2026-12",
    selectedDomain: "ai_collab",
    selectedEdge: null,
    aiRole: "all",
    failFilter: "all",
    awardsExpanded: false,
    tlView: "both"
  };

  // Theme
  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    const btn = $("#btn-theme");
    if (btn) btn.textContent = t === "dark" ? "☀ 浅色" : "☾ 深色";
    try { localStorage.setItem("lifenode_yir2026_theme", t); } catch (_) {}
  }
  $("#btn-theme").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || "light";
    applyTheme(cur === "dark" ? "light" : "dark");
  });
  try {
    const saved = localStorage.getItem("lifenode_yir2026_theme");
    if (saved === "dark" || saved === "light") applyTheme(saved);
  } catch (_) {}

  // Tooltip
  const tipEl = $("#tooltip");
  function showTip(evt, html) {
    tipEl.innerHTML = html;
    tipEl.setAttribute("aria-hidden", "false");
    tipEl.classList.add("show");
    moveTip(evt);
  }
  function moveTip(evt) {
    const pad = 14;
    const w = tipEl.offsetWidth || 200;
    const h = tipEl.offsetHeight || 60;
    let x = evt.clientX + pad;
    let y = evt.clientY + pad;
    if (x + w > window.innerWidth - 10) x = evt.clientX - w - pad;
    if (y + h > window.innerHeight - 10) y = evt.clientY - h - pad;
    tipEl.style.left = Math.max(8, x) + "px";
    tipEl.style.top = Math.max(8, y) + "px";
  }
  function hideTip() {
    tipEl.classList.remove("show");
    tipEl.setAttribute("aria-hidden", "true");
  }

  // Modal
  const modalBackdrop = $("#article-modal");
  function openArticleModal(art) {
    if (!art) return;
    const domHtml = (art.domains || []).map(id => {
      const d = DOMAIN_MAP[id];
      return d ? `<span class="badge" style="background:${d.color}22;color:${d.color}">${esc(d.name)}</span>` : "";
    }).join(" ");
    const tagHtml = (art.tags || []).slice(0, 10).map(t => `<span class="badge" style="background:var(--bg-alt);color:var(--ink-2)">#${esc(t)}</span>`).join(" ");
    const modelHtml = (art.models || []).map(m => `<span class="badge badge-gold">${esc(m)}</span>`).join(" ");

    $("#modal-body").innerHTML = `
      <div><span class="badge badge-pub">公开文章</span></div>
      <h3 class="modal-title" id="modal-article-title">${esc(art.title)}</h3>
      <div class="modal-meta">
        <span class="num">发布日期：${esc(art.date)}</span>
        <span class="num">正文体量：${fmt(art.units)} 阅读单位</span>
        <span>分类：${esc((art.categories || []).join(" / ") || "未分类")}</span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">${domHtml} ${modelHtml}</div>
      ${art.snippet ? `<div class="modal-snippet">${esc(art.snippet)}</div>` : ""}
      ${art.url ? `<a class="modal-btn" href="${esc(art.url)}">阅读这篇博文 ↗</a>` : ""}
      ${tagHtml ? `<div style="margin-top:14px;display:flex;flex-wrap:wrap;gap:6px;">${tagHtml}</div>` : ""}
    `;
    modalBackdrop.classList.add("open");
    $("#modal-close").focus();
  }
  $("#modal-close").addEventListener("click", () => modalBackdrop.classList.remove("open"));
  modalBackdrop.addEventListener("click", e => { if (e.target === modalBackdrop) modalBackdrop.classList.remove("open"); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") modalBackdrop.classList.remove("open"); });

  function get2026Articles() {
    return DATA.articles.filter(a => a.year === "2026");
  }

  function findArticleByTitleOrDate(title, date) {
    const clean = s => String(s || "").replace(/[\s｜|:：,，.。!！?？~～「」“”"'（）()【】\[\]—\-]/g, "").toLowerCase();
    const target = clean(title);
    let hit = DATA.articles.find(a => (!date || a.date === date) && clean(a.title) === target);
    if (!hit) hit = DATA.articles.find(a => (!date || a.date === date) && (clean(a.title).includes(target.slice(0, 10)) || target.includes(clean(a.title).slice(0, 10))));
    if (!hit) hit = DATA.articles.find(a => clean(a.title).includes(target.slice(0, 8)));
    return hit || null;
  }

  function jumpToExplorer({ month, domain, len, search } = {}) {
    if (month !== undefined) $("#exp-month").value = month;
    if (domain !== undefined) $("#exp-domain").value = domain;
    if (len !== undefined) $("#exp-len").value = len;
    if (search !== undefined) $("#exp-search").value = search;
    $("#exp-year").value = "2026";
    renderExplorer();
    $("#corpus-explorer").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---------------------------------------------------------------------------
  // 01. OVERVIEW
  // ---------------------------------------------------------------------------
  function renderOverview() {
    const st = DATA.computed;
    const peakCountMonth = [...st.monthly].sort((a, b) => b.count - a.count)[0];
    const peakUnitsMonth = [...st.monthly].sort((a, b) => b.units - a.units)[0];
    const decShare = st.units2026 ? ((peakUnitsMonth.units / st.units2026) * 100).toFixed(1) : "0.0";

    $("#hero-meta").innerHTML = `
      <span>统计范围：<strong>仅公开博客已发布文章（截至 ${esc(DATA.cutoffDate)}）</strong></span>
      <span>2026 公开文章：<strong>${fmt(st.count2026)}</strong> 篇 · <strong>${fmt(st.units2026)}</strong> 阅读单位</span>
      <span>2025 年末对照：<strong>${fmt(st.count2025)}</strong> 篇 · <strong>${fmt(st.units2025)}</strong> 阅读单位</span>
      <span>分类口径：<strong>八大领域多标签统计</strong></span>
    `;

    $("#kpi-grid").innerHTML = `
      <div class="kpi">
        <div class="kpi-label">2026 公开博文总数</div>
        <div class="kpi-val accent">${fmt(st.count2026)}<span style="font-size:14px;font-weight:400"> 篇</span></div>
        <div class="kpi-sub">截至 ${esc(DATA.cutoffDate)} · 全站公开累计 ${fmt(st.totalPublished)} 篇</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">2026 正文阅读单位</div>
        <div class="kpi-val gold">${fmt(st.units2026)}</div>
        <div class="kpi-sub">中文按字、英文按词，排除代码块与 URL</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">篇幅中位数 / 平均数</div>
        <div class="kpi-val">${fmt(st.medianUnits2026)} <span style="font-size:14px;color:var(--ink-muted)">/ ${fmt(st.avgUnits2026)}</span></div>
        <div class="kpi-sub">灵感短记（&lt;150）${st.shortCount2026} 篇 · 深度长文（2,000+）${st.longCount2026} 篇</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">密度峰值 vs 体量峰值</div>
        <div class="kpi-val" style="font-size:20px;padding-top:4px;">${esc(peakCountMonth.label)} <span style="color:var(--ink-muted)">vs</span> ${esc(peakUnitsMonth.label)}</div>
        <div class="kpi-sub">${esc(peakCountMonth.label)} ${peakCountMonth.count} 篇最高；${esc(peakUnitsMonth.label)} ${fmt(peakUnitsMonth.units)} 单位（占 ${decShare}%）</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">2025 年末公开对照</div>
        <div class="kpi-val">${fmt(st.count2025)}<span style="font-size:14px;font-weight:400"> 篇</span></div>
        <div class="kpi-sub">${fmt(st.units2025)} 阅读单位 · 12 月中位跃升至 ${fmt(st.monthly[11].medianUnits)}</div>
      </div>
    `;

    renderMonthlyComboChart(st);
    renderLengthChart(st);
    renderTierDonut(st);
    renderDomainsBar(st);

    $("#overview-caveat").innerHTML = `
      <strong>统计口径与无障碍说明：</strong>
      ${DATA.editorial.meta.dataCaveats.map(c => `<div style="margin-top:4px;">• ${esc(c)}</div>`).join("")}
    `;
  }

  function renderMonthlyComboChart(st) {
    const W = 680, H = 290, padL = 42, padR = 54, padT = 22, padB = 38;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const months = st.monthly;
    const maxCnt = Math.max(...months.map(m => m.count), 45);
    const maxUnits = Math.max(...months.map(m => m.units), 100000);
    const stepX = plotW / months.length;
    const barW = Math.min(28, stepX * 0.56);

    let gridSvg = "";
    for (let i = 0; i <= 4; i++) {
      const y = padT + plotH - (plotH * i / 4);
      const vCnt = Math.round(maxCnt * i / 4);
      const vU = Math.round(maxUnits * i / 4 / 1000);
      gridSvg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="${i === 0 ? "" : "3 3"}" />`;
      gridSvg += `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="var(--ink-muted)" class="num">${vCnt}</text>`;
      gridSvg += `<text x="${W - padR + 8}" y="${y + 4}" text-anchor="start" font-size="10.5" fill="var(--gold)" class="num">${vU}k</text>`;
    }

    let barsSvg = "";
    const pts = [];
    months.forEach((m, idx) => {
      const cx = padL + stepX * idx + stepX / 2;
      const x = cx - barW / 2;
      let curY = padT + plotH;
      const regularCnt = Math.max(0, m.count - m.shortCount - m.longCount);

      [
        { v: regularCnt, c: "var(--indigo)" },
        { v: m.longCount, c: "var(--sage)" },
        { v: m.shortCount, c: "var(--rose)" }
      ].forEach(s => {
        if (!s.v) return;
        const h = (s.v / maxCnt) * plotH;
        curY -= h;
        barsSvg += `<rect x="${x.toFixed(1)}" y="${curY.toFixed(1)}" width="${barW}" height="${h.toFixed(1)}" fill="${s.c}" opacity="0.86" rx="2" />`;
      });

      const uy = padT + plotH - (m.units / maxUnits) * plotH;
      pts.push([cx, uy, m]);
      barsSvg += `<text x="${cx.toFixed(1)}" y="${H - 14}" text-anchor="middle" font-size="11" fill="var(--ink-2)">${m.label}</text>`;
      barsSvg += `<rect class="m-hit" data-idx="${idx}" x="${(padL + stepX * idx).toFixed(1)}" y="${padT}" width="${stepX.toFixed(1)}" height="${plotH + 22}" fill="transparent" tabindex="0" role="button" aria-label="${m.label}：${m.count} 篇，${fmt(m.units)} 阅读单位，点击筛选" style="cursor:pointer" />`;
    });

    const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    const dotsSvg = pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="4" fill="var(--surface)" stroke="var(--gold)" stroke-width="2.2" pointer-events="none" />`).join("");

    $("#chart-monthly").innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="2026年各月公开博客产量与阅读单位组合图">
        <title>2026 月度公开产量与阅读单位组合图</title>
        <desc>柱状图表示每月公开文章篇数，折线表示每月正文阅读单位。</desc>
        <text x="${padL}" y="12" font-size="10.5" fill="var(--ink-muted)">篇数</text>
        <text x="${W - padR}" y="12" text-anchor="end" font-size="10.5" fill="var(--gold)">阅读单位</text>
        ${gridSvg}
        ${barsSvg}
        <path d="${linePath}" fill="none" stroke="var(--gold)" stroke-width="2.4" stroke-linejoin="round" pointer-events="none" />
        ${dotsSvg}
      </svg>`;

    $$("#chart-monthly .m-hit").forEach(el => {
      const m = months[Number(el.dataset.idx)];
      const regularCnt = Math.max(0, m.count - m.shortCount - m.longCount);
      el.addEventListener("mouseenter", e => {
        showTip(e, `<strong>${m.month}（${m.label}）</strong><br>
          公开文章 <b>${m.count}</b> 篇（长文 ${m.longCount} / 常规 ${regularCnt} / 短记 ${m.shortCount}）<br>
          阅读单位：<b>${fmt(m.units)}</b><br>
          中位数 ${fmt(m.medianUnits)} · 均值 ${fmt(m.avgUnits)}<br>
          <span style="opacity:.78">点击定位该月文章</span>`);
      });
      el.addEventListener("mousemove", moveTip);
      el.addEventListener("mouseleave", hideTip);
      const activate = () => {
        state.ringMonth = m.month;
        renderRingInspector();
        renderRingsChart();
        jumpToExplorer({ month: m.month });
      };
      el.addEventListener("click", activate);
      el.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); } });
    });
  }

  function renderLengthChart(st) {
    const W = 400, H = 164, padL = 78, padR = 68, padT = 8, padB = 10;
    const rows = st.lengthDist;
    const maxC = Math.max(...rows.map(r => r.count), 1);
    const rowH = (H - padT - padB) / rows.length;
    const barMaxW = W - padL - padR;

    const svg = rows.map((r, i) => {
      const y = padT + i * rowH;
      const bw = Math.max(4, (r.count / maxC) * barMaxW);
      const pct = st.count2026 ? (r.count / st.count2026 * 100).toFixed(1) : "0.0";
      return `<g class="len-row" data-min="${r.min}" data-max="${r.max}" tabindex="0" role="button" aria-label="${r.label} 阅读单位（${r.desc}）：${r.count} 篇，占比 ${pct}%" style="cursor:pointer">
        <text x="${padL - 8}" y="${y + rowH * 0.62}" text-anchor="end" font-size="11.5" fill="var(--ink-2)" class="num">${r.label}</text>
        <rect x="${padL}" y="${y + 4}" width="${bw.toFixed(1)}" height="${(rowH - 10).toFixed(1)}" rx="4" fill="${i === 4 ? "var(--gold)" : "var(--indigo)"}" opacity="${0.52 + i * 0.11}" />
        <text x="${(padL + bw + 6).toFixed(1)}" y="${y + rowH * 0.62}" font-size="11" fill="var(--ink-muted)" class="num">${r.count}篇 (${pct}%)</text>
      </g>`;
    }).join("");

    $("#chart-length").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="2026 公开文章篇幅分布直方图"><title>篇幅分布</title>${svg}</svg>`;
    $$("#chart-length .len-row").forEach((el, idx) => {
      const r = rows[idx];
      el.addEventListener("mouseenter", e => showTip(e, `<strong>${r.label} 阅读单位（${r.desc}）</strong><br>共 ${r.count} 篇 · 点击在目录中筛选`));
      el.addEventListener("mousemove", moveTip);
      el.addEventListener("mouseleave", hideTip);
      const activate = () => jumpToExplorer({ len: `${r.min}-${r.max}` });
      el.addEventListener("click", activate);
      el.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); } });
    });
  }

  function renderTierDonut(st) {
    const total = st.count2026 || 1;
    const arts = get2026Articles();
    const parts = [
      { label: "深度长文（2,000+）", val: arts.filter(a => a.units >= 2000).length, color: "var(--gold)", filter: "4000-999999" },
      { label: "标准随笔（500–1,999）", val: arts.filter(a => a.units >= 500 && a.units < 2000).length, color: "var(--indigo)", filter: "500-1499" },
      { label: "日常片段（150–499）", val: arts.filter(a => a.units >= 150 && a.units < 500).length, color: "var(--sage)", filter: "150-499" },
      { label: "灵感短记（<150）", val: arts.filter(a => a.units < 150).length, color: "var(--rose)", filter: "0-149" }
    ];
    const r = 46, c = 2 * Math.PI * r;
    let offset = 0;
    const circles = parts.map(p => {
      const dash = (p.val / total) * c;
      const seg = `<circle cx="62" cy="62" r="${r}" fill="none" stroke="${p.color}" stroke-width="16" stroke-dasharray="${dash.toFixed(2)} ${(c - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 62 62)" />`;
      offset += dash;
      return seg;
    }).join("");

    $("#chart-tier-donut").innerHTML = `
      <div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap;">
        <svg width="124" height="124" viewBox="0 0 124 124" role="img" aria-label="2026 公开文章篇幅层级环形图" style="flex-shrink:0">
          <title>公开文章篇幅层级占比</title>
          ${circles}
          <text x="62" y="59" text-anchor="middle" font-size="18" font-weight="700" fill="var(--ink)" class="num">${st.count2026}</text>
          <text x="62" y="75" text-anchor="middle" font-size="10.5" fill="var(--ink-muted)">公开合计</text>
        </svg>
        <div style="flex:1;min-width:170px;display:flex;flex-direction:column;gap:7px;font-size:12.5px;">
          ${parts.map(p => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span style="display:flex;align-items:center;gap:7px;"><i style="width:10px;height:10px;border-radius:3px;background:${p.color};display:inline-block"></i>${p.label}</span>
              <span class="num"><b>${p.val}</b> 篇 <span style="color:var(--ink-muted)">(${(p.val / total * 100).toFixed(1)}%)</span></span>
            </div>`).join("")}
        </div>
      </div>`;
  }

  function renderDomainsBar(st) {
    const nodes = [...st.network.nodes].sort((a, b) => b.count - a.count);
    const maxC = Math.max(...nodes.map(n => n.count), 1);
    const W = 960, rowH = 30, H = nodes.length * rowH + 8, padL = 112, padR = 148;
    const maxW = W - padL - padR;

    const svg = nodes.map((n, i) => {
      const y = 4 + i * rowH;
      const bw = Math.max(4, (n.count / maxC) * maxW);
      return `<g class="dom-bar" data-id="${n.id}" tabindex="0" role="button" aria-label="${esc(n.name)}：${n.count} 篇，${fmt(n.units)} 阅读单位，点击聚焦" style="cursor:pointer">
        <text x="${padL - 10}" y="${y + 18}" text-anchor="end" font-size="12.5" fill="var(--ink)" font-weight="500">${esc(n.name)}</text>
        <rect x="${padL}" y="${y + 5}" width="${bw.toFixed(1)}" height="16" rx="3" fill="${n.color}" opacity="0.9" />
        <text x="${(padL + bw + 8).toFixed(1)}" y="${y + 17}" font-size="11.5" fill="var(--ink-muted)" class="num">${n.count} 篇 · ${fmt(n.units)} 单位</text>
      </g>`;
    }).join("");

    $("#chart-domains-bar").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="八大观察领域多标签分布条形图"><title>八大领域分布（多标签口径）</title>${svg}</svg>`;
    $$("#chart-domains-bar .dom-bar").forEach(el => {
      const id = el.dataset.id;
      const n = nodes.find(x => x.id === id);
      el.addEventListener("mouseenter", e => showTip(e, `<strong>${esc(n.name)}</strong><br>${esc(n.desc)}<br>点击在跨领域地图中聚焦`));
      el.addEventListener("mousemove", moveTip);
      el.addEventListener("mouseleave", hideTip);
      const activate = () => {
        state.selectedDomain = id;
        state.selectedEdge = null;
        renderNetwork();
        $("#sec-network").scrollIntoView({ behavior: "smooth" });
      };
      el.addEventListener("click", activate);
      el.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); } });
    });
  }

  // ---------------------------------------------------------------------------
  // 02. TREE RINGS
  // ---------------------------------------------------------------------------
  function initRingPills() {
    $("#ring-theme-pills").innerHTML = [
      `<button class="pill active" type="button" data-theme="all">全部主题</button>`,
      ...DATA.domains.map(d => `<button class="pill" type="button" data-theme="${d.id}"><i class="dot" style="background:${d.color}"></i>${esc(d.short)}</button>`)
    ].join("");
    $$("#ring-theme-pills .pill").forEach(btn => {
      btn.addEventListener("click", () => {
        $$("#ring-theme-pills .pill").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        state.ringTheme = btn.dataset.theme;
        renderRingsChart();
        renderRingInspector();
      });
    });
  }

  function renderRingsChart() {
    const st = DATA.computed;
    const arts = get2026Articles();
    const W = 560, H = 560, cx = 280, cy = 280;
    const minR = 46, maxR = 248;
    const stepR = (maxR - minR) / 11;
    const maxUnits = Math.max(...st.monthly.map(m => m.units), 1);
    const theme = state.ringTheme;
    const activeColor = theme === "all" ? "var(--gold)" : (DOMAIN_MAP[theme]?.color || "var(--indigo)");

    $("#ring-chart-title").textContent = theme === "all"
      ? "2026 公开年轮 · 全部主题（1月内芯 → 12月外环）"
      : `2026 公开年轮 · 聚焦「${DOMAIN_MAP[theme].name}」`;

    function ringPath(radius, seed) {
      const steps = 72;
      let d = "";
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2 - Math.PI / 2;
        const wobble = Math.sin(a * 3 + seed) * 2.1 + Math.cos(a * 5 - seed * 0.7) * 1.1;
        const rr = radius + wobble;
        const x = cx + Math.cos(a) * rr;
        const y = cy + Math.sin(a) * rr;
        d += (i === 0 ? "M" : "L") + x.toFixed(1) + "," + y.toFixed(1);
      }
      return d + "Z";
    }

    let ringsSvg = "";
    [0, 0.25, 0.5, 0.75].forEach((f, i) => {
      const a = f * Math.PI * 2 - Math.PI / 2;
      const x1 = cx + Math.cos(a) * (minR - 10);
      const y1 = cy + Math.sin(a) * (minR - 10);
      const x2 = cx + Math.cos(a) * (maxR + 16);
      const y2 = cy + Math.sin(a) * (maxR + 16);
      const lbls = ["月初 · 1日", "8日", "月中 · 16日", "24日"];
      const lx = cx + Math.cos(a) * (maxR + 25);
      const ly = cy + Math.sin(a) * (maxR + 25);
      ringsSvg += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--border)" stroke-dasharray="2 4" />`;
      ringsSvg += `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" font-size="10" fill="var(--ink-muted)">${lbls[i]}</text>`;
    });

    st.monthly.forEach((m, idx) => {
      const r = minR + idx * stepR;
      const isSelected = state.ringMonth === m.month;
      const matchCount = theme === "all" ? m.count : (m.domains[theme] || 0);
      const sw = 1.2 + (m.units / maxUnits) * 6.5;
      const op = theme === "all"
        ? (isSelected ? 0.58 : 0.22)
        : (matchCount > 0 ? (isSelected ? 0.65 : 0.34) : 0.08);
      ringsSvg += `<path class="ring-band" data-month="${m.month}" d="${ringPath(r, idx * 1.13)}" fill="none" stroke="${isSelected ? activeColor : "var(--ink-muted)"}" stroke-width="${isSelected ? sw + 2.5 : sw}" opacity="${op}" style="cursor:pointer;transition:opacity 0.2s" />`;
      const la = -Math.PI / 2 + 0.14;
      const lx = cx + Math.cos(la) * r;
      const ly = cy + Math.sin(la) * r;
      ringsSvg += `<text x="${lx.toFixed(1)}" y="${(ly + 3).toFixed(1)}" font-size="9.5" font-weight="${isSelected ? "700" : "500"}" fill="${isSelected ? "var(--gold)" : "var(--ink-muted)"}" pointer-events="none">${m.label}</text>`;
    });

    const daySlot = {};
    let dotsSvg = "";
    arts.forEach(art => {
      const mIdx = Number(art.month.slice(5, 7)) - 1;
      if (mIdx < 0 || mIdx > 11) return;
      const day = Number(art.date.slice(8, 10)) || 15;
      const k = daySlot[art.date] || 0;
      daySlot[art.date] = k + 1;

      const baseR = minR + mIdx * stepR;
      const angle = ((day - 1 + (k * 0.22)) / 31.5) * Math.PI * 2 - Math.PI / 2;
      const wobble = Math.sin(angle * 3 + mIdx * 1.13) * 2.1 + Math.cos(angle * 5 - mIdx * 1.13 * 0.7) * 1.1;
      const rOff = (k % 2 === 0 ? 1 : -1) * Math.min(5, Math.floor(k / 2) * 2.2);
      const rr = baseR + wobble + rOff;
      const x = cx + Math.cos(angle) * rr;
      const y = cy + Math.sin(angle) * rr;

      const matchesTheme = theme === "all" || (art.domains || []).includes(theme);
      const primaryDom = theme !== "all" && matchesTheme ? theme : (art.domains[0] || "personal_thought");
      const col = DOMAIN_MAP[primaryDom]?.color || "#555B87";
      const dotR = Math.max(2.8, Math.min(8.2, 2.3 + Math.log10(Math.max(art.units, 20)) * 1.38));
      const opacity = matchesTheme ? (art.month === state.ringMonth ? 0.96 : 0.8) : 0.1;

      dotsSvg += `<circle class="ring-dot" data-id="${art.id}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${dotR.toFixed(1)}" fill="${col}" stroke="var(--surface)" stroke-width="0.7" opacity="${opacity}" style="cursor:pointer" />`;
    });

    $("#chart-rings").innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="2026 博客年轮同心圆图，共 ${st.count2026} 篇公开文章">
        <title>2026 博客年轮</title>
        <desc>12 个同心环带对应 1 月至 12 月，环上圆点代表每篇公开博文，支持点击切换月份与查看文章卡片。</desc>
        <circle cx="${cx}" cy="${cy}" r="24" fill="var(--bg-alt)" stroke="var(--border)" />
        <text x="${cx}" y="${cy - 2}" text-anchor="middle" font-size="11.5" font-weight="700" fill="var(--ink)" class="serif">2026</text>
        <text x="${cx}" y="${cy + 12}" text-anchor="middle" font-size="9" fill="var(--ink-muted)" class="num">${st.count2026} 篇</text>
        ${ringsSvg}
        ${dotsSvg}
      </svg>`;

    $$("#chart-rings .ring-band").forEach(el => {
      const m = st.monthly.find(x => x.month === el.dataset.month);
      el.addEventListener("mouseenter", e => showTip(e, `<strong>${m.month}（${m.label}）</strong><br>${m.count} 篇公开文章 · ${fmt(m.units)} 阅读单位<br>点击切到该月列表`));
      el.addEventListener("mousemove", moveTip);
      el.addEventListener("mouseleave", hideTip);
      el.addEventListener("click", () => {
        state.ringMonth = m.month;
        renderRingsChart();
        renderRingInspector();
      });
    });

    const artById = Object.fromEntries(arts.map(a => [a.id, a]));
    $$("#chart-rings .ring-dot").forEach(el => {
      const art = artById[el.dataset.id];
      if (!art) return;
      el.addEventListener("mouseenter", e => showTip(e, `<strong>${esc(art.title)}</strong><br>${art.date} · ${fmt(art.units)} 单位 · 点击打开卡片`));
      el.addEventListener("mousemove", moveTip);
      el.addEventListener("mouseleave", hideTip);
      el.addEventListener("click", () => {
        state.ringMonth = art.month;
        renderRingInspector();
        openArticleModal(art);
      });
    });
  }

  function renderRingInspector() {
    const st = DATA.computed;
    const mInfo = st.monthly.find(x => x.month === state.ringMonth) || st.monthly[11];
    let list = get2026Articles().filter(a => a.month === mInfo.month);
    if (state.ringTheme !== "all") list = list.filter(a => (a.domains || []).includes(state.ringTheme));
    list.sort((a, b) => b.units - a.units);

    $("#ring-side-title").textContent = `${mInfo.month}（${mInfo.label}）切片${state.ringTheme === "all" ? "" : " · " + DOMAIN_MAP[state.ringTheme].short}`;
    $("#ring-side-meta").textContent = `${list.length} 篇 · ${fmt(list.reduce((s, a) => s + a.units, 0))} 单位`;
    $("#ring-side-sub").textContent = state.ringTheme === "all"
      ? `当月公开文章 ${mInfo.count} 篇，按阅读单位由高到低排列：`
      : `「${DOMAIN_MAP[state.ringTheme].name}」在 ${mInfo.label} 命中 ${list.length} 篇：`;

    if (!list.length) {
      $("#ring-article-list").innerHTML = `<div style="padding:24px;text-align:center;color:var(--ink-muted);font-size:13px;">该主题在 ${mInfo.label} 无命中记录，可点击年轮其他环带切换月份。</div>`;
      return;
    }

    $("#ring-article-list").innerHTML = list.map(a => `
      <button class="article-mini" type="button" data-id="${a.id}">
        <div class="article-mini-top">
          <span class="num">${a.date} · ${fmt(a.units)} 单位</span>
          <span class="badge badge-pub">公开</span>
        </div>
        <div class="article-mini-title">${esc(a.title)}</div>
      </button>`).join("");

    const artById = Object.fromEntries(list.map(a => [a.id, a]));
    $$("#ring-article-list .article-mini").forEach(btn => {
      btn.addEventListener("click", () => openArticleModal(artById[btn.dataset.id]));
    });
  }

  // ---------------------------------------------------------------------------
  // 03. HEATMAP & PARALLEL TIMELINE
  // ---------------------------------------------------------------------------
  function renderHeatmapAndTimeline() {
    const months = DATA.computed.monthly;
    const head = `<tr><th>领域（多标签）</th>${months.map(m => `<th>${m.label}</th>`).join("")}<th>合计</th></tr>`;
    const body = DATA.domains.map(d => {
      const vals = months.map(m => m.domains[d.id] || 0);
      const maxV = Math.max(...vals, 1);
      const total = vals.reduce((s, v) => s + v, 0);
      return `<tr>
        <td><span style="display:inline-flex;align-items:center;gap:6px;"><i style="width:8px;height:8px;border-radius:50%;background:${d.color};display:inline-block"></i>${esc(d.short)}</span></td>
        ${vals.map((v, i) => {
          const op = v === 0 ? 0.04 : (0.16 + (v / maxV) * 0.72);
          const textCol = v === 0 ? "var(--ink-muted)" : (v / maxV > 0.55 ? "#fff" : "var(--ink)");
          return `<td><button type="button" class="heat-cell" data-dom="${d.id}" data-month="${months[i].month}" aria-label="${esc(d.name)} ${months[i].label} ${v} 篇" style="background:${v === 0 ? "var(--bg-alt)" : d.color};opacity:${v === 0 ? 0.55 : op};color:${textCol}">${v === 0 ? "·" : v}</button></td>`;
        }).join("")}
        <td class="num" style="font-weight:700;color:var(--ink)">${total}</td>
      </tr>`;
    }).join("");

    $("#heatmap-table").innerHTML = `<thead>${head}</thead><tbody>${body}</tbody>`;
    $$("#heatmap-table .heat-cell").forEach(el => {
      el.addEventListener("click", () => jumpToExplorer({ domain: el.dataset.dom, month: el.dataset.month }));
    });

    const rows = DATA.editorial.parallelTimeline;
    const viewCls = state.tlView === "life" ? "only-life" : (state.tlView === "tech" ? "only-tech" : "");
    $("#dual-timeline").innerHTML = rows.map(r => `
      <div class="tl-row ${viewCls}">
        <div class="tl-box life-box tl-life">
          <div>
            <div class="tl-track-tag">生活观察轨 · LIFE</div>
            <h4>${esc(r.life.title)}</h4>
            <p>${esc(r.life.summary)}</p>
          </div>
          <div class="ev-chips">
            ${r.life.evidence.map(ev => `<button type="button" class="ev-chip" data-title="${esc(ev.title)}" data-date="${esc(ev.date)}">${ev.date.slice(5)} · ${esc(ev.title)}</button>`).join("")}
          </div>
        </div>
        <div class="tl-center">
          <div class="tl-period-pill">${esc(r.period)}</div>
          <div class="tl-phase-lbl">${esc(r.phase)}</div>
        </div>
        <div class="tl-box tech-box tl-tech">
          <div>
            <div class="tl-track-tag">技术建设轨 · ENGINEERING</div>
            <h4>${esc(r.tech.title)}</h4>
            <p>${esc(r.tech.summary)}</p>
          </div>
          <div class="ev-chips">
            ${r.tech.evidence.map(ev => `<button type="button" class="ev-chip" data-title="${esc(ev.title)}" data-date="${esc(ev.date)}">${ev.date.slice(5)} · ${esc(ev.title)}</button>`).join("")}
          </div>
        </div>
        <div class="tl-shift-note"><strong>阶段校验：</strong>${esc(r.shiftNote)}</div>
      </div>`).join("");

    $$("#dual-timeline .ev-chip").forEach(btn => {
      btn.addEventListener("click", () => openArticleModal(findArticleByTitleOrDate(btn.dataset.title, btn.dataset.date)));
    });
  }

  $$("#tl-view-pills .pill").forEach(btn => {
    btn.addEventListener("click", () => {
      $$("#tl-view-pills .pill").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.tlView = btn.dataset.view;
      renderHeatmapAndTimeline();
    });
  });

  // ---------------------------------------------------------------------------
  // 04. CROSS-DOMAIN NETWORK
  // ---------------------------------------------------------------------------
  function renderNetwork() {
    const { nodes, edges } = DATA.computed.network;
    const W = 560, H = 480, cx = 280, cy = 240, R = 156;

    const pos = {};
    nodes.forEach((n, i) => {
      const a = (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
      pos[n.id] = {
        x: cx + Math.cos(a) * R,
        y: cy + Math.sin(a) * R,
        lx: cx + Math.cos(a) * (R + 58),
        ly: cy + Math.sin(a) * (R + 52),
        node: n
      };
    });

    const maxW = Math.max(...edges.map(e => e.weight), 1);
    const maxN = Math.max(...nodes.map(n => n.count), 1);

    const edgesSvg = edges.map((e, idx) => {
      const p1 = pos[e.source], p2 = pos[e.target];
      const sw = 1.2 + (e.weight / maxW) * 7.5;
      const isEdgeActive = state.selectedEdge && ((state.selectedEdge.source === e.source && state.selectedEdge.target === e.target) || (state.selectedEdge.source === e.target && state.selectedEdge.target === e.source));
      const isConnected = !state.selectedEdge && (e.source === state.selectedDomain || e.target === state.selectedDomain);
      const op = isEdgeActive ? 0.9 : (isConnected ? 0.55 : 0.12);
      const col = isEdgeActive ? "var(--gold)" : (isConnected ? pos[state.selectedDomain].node.color : "var(--ink-muted)");
      return `<path class="net-edge" data-idx="${idx}" d="M${p1.x.toFixed(1)},${p1.y.toFixed(1)} Q${cx},${cy} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${sw.toFixed(1)}" opacity="${op}" style="cursor:pointer;transition:opacity 0.2s" />`;
    }).join("");

    const nodesSvg = nodes.map(n => {
      const p = pos[n.id];
      const r = 16 + (n.count / maxN) * 20;
      const isSel = !state.selectedEdge && n.id === state.selectedDomain;
      return `<g class="net-node" data-id="${n.id}" tabindex="0" role="button" aria-label="${esc(n.name)}：${n.count} 篇，点击查看代表作" style="cursor:pointer">
        ${isSel ? `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${(r + 6).toFixed(1)}" fill="none" stroke="${n.color}" stroke-width="2" stroke-dasharray="3 3" />` : ""}
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r.toFixed(1)}" fill="${n.color}" opacity="${isSel ? 0.96 : 0.84}" stroke="var(--surface)" stroke-width="2" />
        <text x="${p.x.toFixed(1)}" y="${(p.y + 4).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#fff" class="num">${n.count}</text>
        <text x="${p.lx.toFixed(1)}" y="${(p.ly + 4).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="${isSel ? "700" : "500"}" fill="${isSel ? "var(--ink)" : "var(--ink-2)"}">${esc(n.short)}</text>
      </g>`;
    }).join("");

    $("#chart-network").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="八大观察领域共现关系网络图"><title>跨领域观察地图</title>${edgesSvg}${nodesSvg}</svg>`;

    $$("#chart-network .net-node").forEach(el => {
      const n = nodes.find(x => x.id === el.dataset.id);
      el.addEventListener("mouseenter", e => showTip(e, `<strong>${esc(n.name)}</strong><br>${n.count} 篇公开文章 · ${fmt(n.units)} 单位<br>点击查看代表作与关联边`));
      el.addEventListener("mousemove", moveTip);
      el.addEventListener("mouseleave", hideTip);
      const activate = () => { state.selectedDomain = n.id; state.selectedEdge = null; renderNetwork(); };
      el.addEventListener("click", activate);
      el.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); } });
    });

    $$("#chart-network .net-edge").forEach(el => {
      const edge = edges[Number(el.dataset.idx)];
      el.addEventListener("mouseenter", e => showTip(e, `<strong>${esc(DOMAIN_MAP[edge.source].name)} ↔ ${esc(DOMAIN_MAP[edge.target].name)}</strong><br>真实交叉文章：<b>${edge.weight}</b> 篇<br>点击查看交叉篇目`));
      el.addEventListener("mousemove", moveTip);
      el.addEventListener("mouseleave", hideTip);
      el.addEventListener("click", () => { state.selectedEdge = edge; renderNetwork(); });
    });

    renderNetworkInspector();
  }

  function renderNetworkInspector() {
    const mount = $("#network-inspector");
    const { nodes, edges } = DATA.computed.network;

    if (state.selectedEdge) {
      const e = state.selectedEdge;
      const n1 = DOMAIN_MAP[e.source], n2 = DOMAIN_MAP[e.target];
      const cross = get2026Articles().filter(a => a.domains.includes(e.source) && a.domains.includes(e.target)).sort((a, b) => b.units - a.units);
      mount.innerHTML = `
        <div class="card-title">
          <span>跨界交叉：${esc(n1.short)} ↔ ${esc(n2.short)}</span>
          <button class="ctrl-btn" type="button" id="btn-clear-edge">返回节点</button>
        </div>
        <p class="card-caption">共 <strong>${cross.length}</strong> 篇 2026 公开文章同时命中这两个领域：</p>
        <div class="ring-list" style="max-height:380px;">
          ${cross.map(a => `
            <button type="button" class="article-mini" data-id="${a.id}">
              <div class="article-mini-top"><span class="num">${a.date} · ${fmt(a.units)} 单位</span><span class="badge badge-pub">公开</span></div>
              <div class="article-mini-title">${esc(a.title)}</div>
            </button>`).join("")}
        </div>`;
      $("#btn-clear-edge").addEventListener("click", () => { state.selectedEdge = null; renderNetwork(); });
      const byId = Object.fromEntries(cross.map(a => [a.id, a]));
      $$("#network-inspector .article-mini").forEach(b => b.addEventListener("click", () => openArticleModal(byId[b.dataset.id])));
      return;
    }

    const node = nodes.find(n => n.id === state.selectedDomain) || nodes[0];
    const relEdges = edges.filter(e => e.source === node.id || e.target === node.id).sort((a, b) => b.weight - a.weight).slice(0, 5);

    mount.innerHTML = `
      <div class="card-title">
        <span style="display:flex;align-items:center;gap:8px;"><i style="width:12px;height:12px;border-radius:50%;background:${node.color};display:inline-block"></i>${esc(node.name)}</span>
        <span class="num" style="font-size:13px;color:var(--gold)">${node.count} 篇 · ${fmt(node.units)}u</span>
      </div>
      <p class="card-caption">${esc(node.desc)}</p>
      <div style="font-size:12px;color:var(--ink-muted);margin-bottom:6px;font-weight:600;">最强交叉连接（点击查看交叉文章）：</div>
      <div class="pill-row" style="margin-bottom:14px;">
        ${relEdges.map(e => {
          const otherId = e.source === node.id ? e.target : e.source;
          const other = DOMAIN_MAP[otherId];
          return `<button type="button" class="pill net-rel-btn" data-s="${e.source}" data-t="${e.target}"><i class="dot" style="background:${other.color}"></i>${esc(other.short)} <b class="num">${e.weight}</b></button>`;
        }).join("")}
      </div>
      <div style="font-size:12px;color:var(--ink-muted);margin-bottom:8px;font-weight:600;">该领域公开代表作（点击打开文章卡片）：</div>
      <div class="ring-list" style="max-height:240px;">
        ${node.representatives.map(r => `
          <button type="button" class="article-mini" data-id="${r.id}">
            <div class="article-mini-top"><span class="num">${r.date} · ${fmt(r.units)} 单位</span><span class="badge badge-pub">公开</span></div>
            <div class="article-mini-title">${esc(r.title)}</div>
          </button>`).join("")}
      </div>`;

    const allById = Object.fromEntries(DATA.articles.map(a => [a.id, a]));
    $$("#network-inspector .article-mini").forEach(b => b.addEventListener("click", () => openArticleModal(allById[b.dataset.id])));
    $$("#network-inspector .net-rel-btn").forEach(b => b.addEventListener("click", () => {
      state.selectedEdge = { source: b.dataset.s, target: b.dataset.t };
      renderNetwork();
    }));
  }

  // ---------------------------------------------------------------------------
  // 05. WRITING EVOLUTION
  // ---------------------------------------------------------------------------
  function renderWritingEvolution() {
    const evo = DATA.editorial.writingEvolution;
    const st = DATA.computed;
    $("#evo-summary-text").textContent = evo.summary;

    const arts = get2026Articles();
    const r2025 = DATA.articles.filter(a => a.year === "2025");
    const med = arr => {
      const s = arr.map(x => x.units).sort((a, b) => a - b);
      if (!s.length) return 0;
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
    };
    const sepBug = arts.filter(a => a.month === "2026-09" && (a.title.includes("BugFix") || a.categories.includes("BugFix")));
    const decBug = arts.filter(a => a.month === "2026-12" && (a.title.includes("BugFix") || a.categories.includes("BugFix") || a.categories.includes("算法")));

    const bars = [
      { label: "2025 年末公开对照中位数", val: med(r2025), color: "var(--ink-muted)" },
      { label: "2026-06 高频短记月中位数", val: st.monthly[5].medianUnits, color: "var(--rose)" },
      { label: "2026-09 BugFix 短记中位数", val: med(sepBug), color: "var(--indigo)" },
      { label: "2026-12 全月公开中位数", val: st.monthly[11].medianUnits, color: "var(--sage)" },
      { label: "2026-12 技术/BugFix 长文中位数", val: med(decBug), color: "var(--gold)" }
    ];
    const maxV = Math.max(...bars.map(b => b.val), 1);
    const W = 760, H = 160, padL = 228, padR = 84;
    const maxW = W - padL - padR;

    $("#chart-evo-jump").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="2025与2026不同阶段文章篇幅中位数对比图"><title>篇幅中位数分化对比</title>${bars.map((b, i) => {
      const y = 8 + i * 30;
      const w = Math.max(6, (b.val / maxV) * maxW);
      return `<text x="${padL - 10}" y="${y + 16}" text-anchor="end" font-size="11.5" fill="var(--ink-2)">${b.label}</text>
        <rect x="${padL}" y="${y + 4}" width="${w.toFixed(1)}" height="16" rx="4" fill="${b.color}" opacity="0.88" />
        <text x="${(padL + w + 8).toFixed(1)}" y="${y + 16}" font-size="11.5" font-weight="700" fill="var(--ink)" class="num">${fmt(b.val)} 单位</text>`;
    }).join("")}</svg>`;

    $("#evo-grid").innerHTML = evo.dimensions.map(d => `
      <div class="evo-card">
        <div class="evo-head">
          <span>${esc(d.dim)}</span>
          <span style="font-family:var(--sans);font-size:12px;font-weight:400;color:var(--ink-muted)">早期实证 → 后期演进</span>
        </div>
        <div class="evo-cols">
          <div class="evo-col">
            <div class="evo-era">早期 · ${esc(d.early.period)}</div>
            <div class="evo-pattern">${esc(d.early.pattern)}</div>
            <div class="evo-src">实例：${esc(d.early.exampleTitle)}</div>
            <div class="quote-block">${esc(d.early.quote)}</div>
            <p class="evo-note">${esc(d.early.note)}</p>
          </div>
          <div class="evo-col">
            <div class="evo-era late">后期 · ${esc(d.late.period)}</div>
            <div class="evo-pattern">${esc(d.late.pattern)}</div>
            <div class="evo-src">实例：${esc(d.late.exampleTitle)}</div>
            <div class="quote-block" style="border-left-color:var(--indigo)">${esc(d.late.quote)}</div>
            <p class="evo-note">${esc(d.late.note)}</p>
          </div>
        </div>
      </div>`).join("");
  }

  // ---------------------------------------------------------------------------
  // 06. AI CINEMATIC UNIVERSE
  // ---------------------------------------------------------------------------
  function renderAIUniverse() {
    const st = DATA.computed;
    const uni = DATA.editorial.aiUniverse;
    $("#ai-taxonomy-note").textContent = uni.taxonomyNote;

    const models = uni.cast.map(c => c.key);
    const W = 480, H = 320, cx = 240, cy = 162, R = 112;
    const pos = {};
    models.forEach((m, i) => {
      const a = (i / models.length) * Math.PI * 2 - Math.PI / 2;
      pos[m] = { x: cx + Math.cos(a) * R, y: cy + Math.sin(a) * R };
    });
    const maxCnt = Math.max(...models.map(m => st.aiStats[m]?.count || 1));
    const maxEdge = Math.max(...st.aiEdges.map(e => e.weight), 1);
    const modelColors = { GPT: "#555B87", Claude: "#A97A39", Codex: "#447A64", Gemini: "#4F6D9A", DeepSeek: "#8C6D52", Qwen: "#A35A5A" };

    const edgesSvg = st.aiEdges.map(e => {
      const p1 = pos[e.source], p2 = pos[e.target];
      if (!p1 || !p2) return "";
      const sw = 1.2 + (e.weight / maxEdge) * 6.5;
      return `<line class="ai-edge" data-s="${e.source}" data-t="${e.target}" data-w="${e.weight}" x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="var(--indigo)" stroke-width="${sw.toFixed(1)}" opacity="${0.15 + (e.weight / maxEdge) * 0.55}" style="cursor:pointer" />`;
    }).join("");

    const nodesSvg = models.map(m => {
      const p = pos[m];
      const cnt = st.aiStats[m]?.count || 0;
      const r = 27 + (cnt / maxCnt) * 16;
      return `<g class="ai-node" data-m="${m}" tabindex="0" role="button" aria-label="${m}：2026 公开提及 ${cnt} 篇，点击筛选" style="cursor:pointer">
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r.toFixed(1)}" fill="${modelColors[m]}" opacity="0.9" stroke="var(--surface)" stroke-width="2" />
        <text x="${p.x.toFixed(1)}" y="${(p.y - 2).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#fff">${m}</text>
        <text x="${p.x.toFixed(1)}" y="${(p.y + 12).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="#fff" opacity="0.92" class="num">${cnt}篇</text>
      </g>`;
    }).join("");

    $("#chart-ai-net").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="AI 模型公开提及与同框关系星图"><title>AI 电影宇宙关系星图</title>${edgesSvg}${nodesSvg}</svg>`;
    $$("#chart-ai-net .ai-edge").forEach(el => {
      el.addEventListener("mouseenter", e => showTip(e, `<strong>${el.dataset.s} ↔ ${el.dataset.t}</strong><br>2026 公开同框：<b>${el.dataset.w}</b> 篇`));
      el.addEventListener("mousemove", moveTip);
      el.addEventListener("mouseleave", hideTip);
    });
    $$("#chart-ai-net .ai-node").forEach(el => {
      const m = el.dataset.m;
      const info = st.aiStats[m];
      el.addEventListener("mouseenter", e => showTip(e, `<strong>${m}</strong><br>2026 公开提及：<b>${info.count}</b> 篇<br>点击在目录中筛选`));
      el.addEventListener("mousemove", moveTip);
      el.addEventListener("mouseleave", hideTip);
      const activate = () => jumpToExplorer({ search: m });
      el.addEventListener("click", activate);
      el.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); } });
    });

    const roleKeys = ["actual_dialogue", "engineering_collab", "fictional_role", "corporate_satire"];
    $("#chart-ai-roles").innerHTML = `
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${models.map(m => {
          const info = st.aiStats[m] || { count: 0, roles: {} };
          const totalRoles = roleKeys.reduce((s, k) => s + (info.roles[k] || 0), 0) || 1;
          const focusCount = state.aiRole === "all" ? info.count : (info.roles[state.aiRole] || 0);
          return `<div>
            <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px;">
              <strong>${m}</strong>
              <span class="num" style="color:var(--ink-muted)">${state.aiRole === "all" ? `${info.count} 篇提及` : `${ROLE_LABELS[state.aiRole].label}：${focusCount} 篇`}</span>
            </div>
            <div class="role-bar">
              ${roleKeys.map(k => {
                const v = info.roles[k] || 0;
                const w = (v / totalRoles) * 100;
                const dim = state.aiRole !== "all" && state.aiRole !== k ? 0.16 : 0.92;
                return v ? `<div style="width:${w.toFixed(1)}%;background:${ROLE_LABELS[k].color};opacity:${dim}" title="${ROLE_LABELS[k].label}: ${v}"></div>` : "";
              }).join("")}
            </div>
          </div>`;
        }).join("")}
      </div>
      <div class="chart-legend" style="margin-top:10px;">
        ${roleKeys.map(k => `<span class="legend-item"><i class="legend-swatch" style="background:${ROLE_LABELS[k].color}"></i>${ROLE_LABELS[k].label}</span>`).join("")}
      </div>`;

    $("#ai-cast-grid").innerHTML = uni.cast.map(c => {
      const info = st.aiStats[c.key] || { count: 0, roles: {} };
      const dimCard = state.aiRole !== "all" && !(info.roles[state.aiRole] > 0);
      return `<div class="cast-card" style="opacity:${dimCard ? 0.45 : 1};transition:opacity 0.2s">
        <div class="cast-head">
          <div class="cast-name">${esc(c.displayName)}</div>
          <div class="cast-count">${info.count} 篇</div>
        </div>
        <div class="cast-arch">${esc(c.archetype)}</div>
        <p class="cast-tag">${esc(c.tagline)}</p>
        <div style="display:flex;flex-wrap:wrap;gap:5px;">
          ${c.roles.map(r => `<span class="badge" style="background:var(--bg-alt);color:var(--ink-2)">${esc(r)}</span>`).join("")}
        </div>
        <div style="border-top:1px dashed var(--border);padding-top:8px;display:flex;flex-direction:column;gap:5px;">
          ${c.signatureWorks.map(w => `<button type="button" class="ev-chip" data-title="${esc(w.title)}" data-date="${esc(w.date)}">${w.date.slice(5)} · ${esc(w.title)}</button>`).join("")}
        </div>
      </div>`;
    }).join("");

    $$("#ai-cast-grid .ev-chip").forEach(btn => {
      btn.addEventListener("click", () => openArticleModal(findArticleByTitleOrDate(btn.dataset.title, btn.dataset.date)));
    });

    renderFailMoments();
  }

  function renderFailMoments() {
    const items = DATA.editorial.aiUniverse.failMoments.filter(f => state.failFilter === "all" || f.type === state.failFilter);
    $("#fail-grid").innerHTML = items.map(f => `
      <div class="fail-card ${f.type}">
        <div class="fail-meta">
          <span class="badge ${f.type === "real" ? "badge-sub" : "badge-gold"}">${esc(f.typeLabel)}</span>
          <span class="num" style="font-size:12px;color:var(--ink-muted)">${esc(f.model)} · ${esc(f.date)}</span>
        </div>
        <h4 class="fail-title">${esc(f.title)}</h4>
        <p class="fail-fact">${esc(f.fact)}</p>
        <div class="quote-block" style="border-left-color:${f.type === "real" ? "var(--indigo)" : "var(--gold)"}">${esc(f.quote)}</div>
        <div class="fail-resp"><strong>边界声明：</strong>${esc(f.responsibility)}</div>
        <div style="margin-top:8px;">
          <button type="button" class="ev-chip fail-src-btn" data-title="${esc(f.sourceTitle)}" data-date="${esc(f.date)}">查看原文出处：${esc(f.sourceTitle)}</button>
        </div>
      </div>`).join("");

    $$("#fail-grid .fail-src-btn").forEach(btn => {
      btn.addEventListener("click", () => openArticleModal(findArticleByTitleOrDate(btn.dataset.title, btn.dataset.date)));
    });
  }

  $$("#ai-role-pills .pill").forEach(btn => {
    btn.addEventListener("click", () => {
      $$("#ai-role-pills .pill").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.aiRole = btn.dataset.role;
      renderAIUniverse();
    });
  });

  $$("#fail-filter-pills .pill").forEach(btn => {
    btn.addEventListener("click", () => {
      $$("#fail-filter-pills .pill").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.failFilter = btn.dataset.fail;
      renderFailMoments();
    });
  });

  // ---------------------------------------------------------------------------
  // 07. AWARDS
  // ---------------------------------------------------------------------------
  function renderAwards() {
    const aw = DATA.editorial.awards;
    $("#awards-disclaimer").innerHTML = `<strong>主观评审声明：</strong>${esc(aw.disclaimer)}`;

    const gp = aw.grandPrize;
    $("#grand-prize-mount").innerHTML = `
      <div class="grand-plinth">
        <div class="grand-kicker">GRAND PRIZE · ${esc(gp.category)}</div>
        <h3 id="grand-prize-title" tabindex="0" role="button" style="cursor:pointer" title="点击打开文章卡片">${esc(gp.title)}</h3>
        <div style="display:flex;gap:10px;align-items:center;margin-bottom:12px;flex-wrap:wrap;font-size:12.5px;color:var(--ink-muted)">
          <span class="num">${esc(gp.date)} · ${fmt(gp.units)} 阅读单位</span>
          <span class="badge badge-pub">公开博文 · 可直达阅读</span>
        </div>
        <div class="quote-block">${esc(gp.quote)}</div>
        <p style="margin:10px 0;font-size:14.5px;color:var(--ink-2)"><strong>获奖理由：</strong>${esc(gp.reason)}</p>
        <div class="award-weak"><strong>评委保留意见 / 弱点：</strong>${esc(gp.weakness)}</div>
      </div>`;

    const gpEl = $("#grand-prize-title");
    const openGp = () => openArticleModal(findArticleByTitleOrDate(gp.title, gp.date));
    gpEl.addEventListener("click", openGp);
    gpEl.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openGp(); } });

    $("#awards-grid").innerHTML = aw.list.map(item => `
      <div class="award-card ${state.awardsExpanded ? "open" : ""}" data-id="${item.id}">
        <div class="award-top">
          <div class="award-name">${esc(item.award)}</div>
          <span class="badge badge-gold">${esc(item.badge)}</span>
        </div>
        <button type="button" class="award-work" data-title="${esc(item.title)}" data-date="${esc(item.date)}">${esc(item.title)}</button>
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--ink-muted);">
          <span class="num">${esc(item.date)} · ${fmt(item.units)} 单位</span>
          <button type="button" class="award-toggle" aria-expanded="${state.awardsExpanded ? "true" : "false"}">${state.awardsExpanded ? "收起评语 ▴" : "展开理由与弱点 ▾"}</button>
        </div>
        <div class="award-details">
          <div><strong>获奖理由：</strong>${esc(item.reason)}</div>
          <div class="award-weak"><strong>弱点与保留意见：</strong>${esc(item.weakness)}</div>
        </div>
      </div>`).join("");

    $$("#awards-grid .award-toggle").forEach(btn => {
      btn.addEventListener("click", () => {
        const card = btn.closest(".award-card");
        const isOpen = card.classList.toggle("open");
        btn.setAttribute("aria-expanded", String(isOpen));
        btn.textContent = isOpen ? "收起评语 ▴" : "展开理由与弱点 ▾";
      });
    });
    $$("#awards-grid .award-work").forEach(el => {
      el.addEventListener("click", () => openArticleModal(findArticleByTitleOrDate(el.dataset.title, el.dataset.date)));
    });
  }

  $("#btn-expand-awards").addEventListener("click", () => {
    state.awardsExpanded = !state.awardsExpanded;
    $("#btn-expand-awards").textContent = state.awardsExpanded ? "收起全部评语" : "展开全部评语";
    renderAwards();
  });

  // ---------------------------------------------------------------------------
  // 08. TRACK SHIFTS
  // ---------------------------------------------------------------------------
  function renderTrackShifts() {
    $("#shifts-list").innerHTML = DATA.editorial.trackShifts.map(s => `
      <div class="shift-card">
        <div class="shift-header">
          <span class="badge badge-sub">${esc(s.tag)}</span>
          <h3>${esc(s.title)}</h3>
        </div>
        <div class="shift-steps">
          <div class="shift-step s-old">
            <div class="shift-step-label">01 旧判断</div>
            <div>${esc(s.oldJudgment)}</div>
          </div>
          <div class="shift-step s-ev">
            <div class="shift-step-label">02 新证据</div>
            <ul>${s.newEvidence.map(x => `<li>${esc(x)}</li>`).join("")}</ul>
          </div>
          <div class="shift-step s-strat">
            <div class="shift-step-label">03 修正策略</div>
            <div>${esc(s.revisedStrategy)}</div>
          </div>
          <div class="shift-step s-act">
            <div class="shift-step-label">04 具体行动</div>
            <ul>${s.actions.map(x => `<li>${esc(x)}</li>`).join("")}</ul>
          </div>
        </div>
      </div>`).join("");
  }

  // ---------------------------------------------------------------------------
  // 09. EPILOGUE & EXPLORER
  // ---------------------------------------------------------------------------
  function renderEpilogue() {
    const ep = DATA.editorial.epilogue;
    $("#epilogue-mount").innerHTML = `
      <p class="epilogue-lead">${esc(ep.opening)}</p>
      <div class="thread-grid">
        ${ep.threads.map(t => `
          <div class="thread-card">
            <div>
              <div class="thread-num">THREAD ${t.num}</div>
              <h3>${esc(t.title)}</h3>
              <div class="thread-sub">${esc(t.subtitle)}</div>
              <p class="thread-body">${esc(t.body)}</p>
            </div>
            <div class="thread-anchor">${esc(t.anchor)}</div>
          </div>`).join("")}
      </div>
      <p class="epilogue-closing">${esc(ep.closing)}</p>
    `;
  }

  function initExplorerSelects() {
    $("#exp-domain").innerHTML = `<option value="all">全部领域（多标签）</option>` + DATA.domains.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join("");
    const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(m => `2026-${String(m).padStart(2, "0")}`);
    $("#exp-month").innerHTML = `<option value="all">全部月份</option>` + months.map(ym => `<option value="${ym}">${ym}</option>`).join("");
    ["#exp-search", "#exp-year", "#exp-domain", "#exp-month", "#exp-len", "#exp-sort"].forEach(sel => {
      $(sel).addEventListener("input", renderExplorer);
      $(sel).addEventListener("change", renderExplorer);
    });
  }

  function renderExplorer() {
    const q = ($("#exp-search").value || "").trim().toLowerCase();
    const yr = $("#exp-year").value;
    const dom = $("#exp-domain").value;
    const mon = $("#exp-month").value;
    const len = $("#exp-len").value;
    const sort = $("#exp-sort").value;

    let rows = DATA.articles.filter(a => {
      if (yr !== "all" && a.year !== yr) return false;
      if (dom !== "all" && !(a.domains || []).includes(dom)) return false;
      if (mon !== "all" && a.month !== mon) return false;
      if (len !== "all") {
        const [mn, mx] = len.split("-").map(Number);
        if (a.units < mn || a.units > mx) return false;
      }
      if (q) {
        const hay = `${a.title} ${(a.tags || []).join(" ")} ${(a.models || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sort === "date-desc") rows.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
    else if (sort === "date-asc") rows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    else if (sort === "units-desc") rows.sort((a, b) => b.units - a.units);

    const totalU = rows.reduce((s, a) => s + a.units, 0);
    $("#explorer-count").textContent = `命中 ${rows.length} 篇 · 合计 ${fmt(totalU)} 阅读单位`;

    $("#explorer-tbody").innerHTML = rows.slice(0, 200).map(a => `
      <tr data-id="${a.id}" tabindex="0">
        <td class="num" style="color:var(--ink-muted)">${esc(a.date)}</td>
        <td>${esc(a.title)}</td>
        <td class="num" style="text-align:right">${fmt(a.units)}</td>
        <td>${(a.domains || []).slice(0, 2).map(id => `<span class="badge" style="background:${DOMAIN_MAP[id]?.color || "#666"}20;color:${DOMAIN_MAP[id]?.color || "#666"};margin-right:3px">${esc(DOMAIN_MAP[id]?.short || id)}</span>`).join("")}</td>
      </tr>`).join("") + (rows.length > 200 ? `<tr><td colspan="4" style="text-align:center;color:var(--ink-muted);padding:12px;">仅展示前 200 条，请使用上方筛选条件缩小范围（共命中 ${rows.length} 条）。</td></tr>` : "");

    const byId = Object.fromEntries(rows.map(a => [a.id, a]));
    $$("#explorer-tbody tr[data-id]").forEach(tr => {
      const open = () => openArticleModal(byId[tr.dataset.id]);
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
    });
  }

  // Scroll spy
  function initScrollSpy() {
    const sections = $$("section.chapter");
    const navLinks = $$("#top-nav a");
    window.addEventListener("scroll", () => {
      const y = window.scrollY + 110;
      let cur = sections[0]?.id;
      for (const s of sections) {
        if (s.offsetTop <= y) cur = s.id;
      }
      navLinks.forEach(a => a.classList.toggle("active", a.getAttribute("href") === "#" + cur));
    }, { passive: true });
  }

  // Fetch data.json dynamically (separated from page rendering)
  fetch("./data.json")
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then(json => {
      DATA = json;
      DOMAIN_MAP = Object.fromEntries(DATA.domains.map(d => [d.id, d]));
      $("#app-loading").hidden = true;
      $("#app-root").hidden = false;

      initRingPills();
      initExplorerSelects();
      renderOverview();
      renderRingsChart();
      renderRingInspector();
      renderHeatmapAndTimeline();
      renderNetwork();
      renderWritingEvolution();
      renderAIUniverse();
      renderAwards();
      renderTrackShifts();
      renderEpilogue();
      renderExplorer();
      initScrollSpy();

      $("#footer-build-info").textContent = `公开数据更新于 ${DATA.generatedAt} · 统计截止 ${DATA.cutoffDate}`;
    })
    .catch(err => {
      $("#app-loading").innerHTML = `
        <div class="callout" style="max-width:560px;margin:24px auto;text-align:left;">
          <strong>未能加载公开数据（./data.json）：</strong>${esc(err.message)}。<br>
          若在本地预览，请通过 <code>npm run server</code> 打开 <code>http://localhost:4000/year-in-review/2026/</code>，勿直接以 <code>file://</code> 协议打开。
        </div>`;
    });
})();
