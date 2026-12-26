// ==UserScript==
// @name         AI平台连续工作助手（DeepSeek / 元宝 / 豆包 / Kimi）
// @namespace    https://local.ai-continuity-assistant/
// @version      2.2.0
// @description  智能记忆候选审查、冲突/过期检查、项目检索、上下文容量估算、聊天快照、跨平台续聊、额度与费用账本。不会调用平台私有接口，也不会绕过额度限制。
// @author       OpenAI
// @match        https://chat.deepseek.com/*
// @match        https://yuanbao.tencent.com/*
// @match        https://www.doubao.com/*
// @match        https://doubao.com/*
// @match        https://www.kimi.com/*
// @match        https://kimi.com/*
// @match        https://www.kimi.ai/*
// @match        https://kimi.ai/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_download
// @grant        GM_setClipboard
// @grant        GM_openInTab
// @grant        GM_registerMenuCommand
// ==/UserScript==

(() => {
  'use strict';

  const VERSION = '2.2.0';
  const DB_KEY = 'aicwa_database_v1';
  const PENDING_HANDOFF_KEY = 'aicwa_pending_handoff_v1';
  const MAX_TRANSCRIPT_CHARS = 90000;
  const MAX_SNAPSHOTS = 30;
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));
  const nowISO = () => new Date().toISOString();
  const localDate = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  };
  const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const safeParse = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };

  const HOSTS = {
    deepseek: {
      label: 'DeepSeek', home: 'https://chat.deepseek.com/',
      official: [
        { label: 'DeepSeek 官方网页', url: 'https://chat.deepseek.com/' },
        { label: 'DeepSeek 隐私政策（含历史对话管理说明）', url: 'https://cdn.deepseek.com/policies/zh-CN/deepseek-privacy-policy.html' },
        { label: 'DeepSeek API 文档（非消费者会员价格页）', url: 'https://api-docs.deepseek.com/zh-cn/' }
      ]
    },
    yuanbao: {
      label: '腾讯元宝', home: 'https://yuanbao.tencent.com/',
      official: [
        { label: '腾讯元宝官方网页', url: 'https://yuanbao.tencent.com/' }
      ]
    },
    doubao: {
      label: '豆包', home: 'https://www.doubao.com/chat/',
      official: [
        { label: '豆包官方网页', url: 'https://www.doubao.com/' },
        { label: '豆包订阅页（以登录后的实时展示为准）', url: 'https://www.doubao.com/member/subscription' },
        { label: '豆包付费服务协议', url: 'https://www.doubao.com/legal/ey01' }
      ]
    },
    kimi: {
      label: 'Kimi', home: 'https://www.kimi.com/',
      official: [
        { label: 'Kimi 官方网页', url: 'https://www.kimi.com/' },
        { label: 'Kimi 记忆帮助', url: 'https://www.kimi.com/help/features/memory-space' },
        { label: 'Kimi 项目与项目记忆', url: 'https://www.kimi.com/help/features/project' },
        { label: 'Kimi 会员额度规则', url: 'https://www.kimi.com/help/membership/membership-update-rules' },
        { label: 'Kimi 会员价格与权益', url: 'https://www.kimi.com/help/membership/membership-overview' }
      ]
    }
  };

  function detectPlatform() {
    const h = location.hostname.toLowerCase();
    if (h.includes('deepseek')) return 'deepseek';
    if (h.includes('yuanbao.tencent')) return 'yuanbao';
    if (h.includes('doubao')) return 'doubao';
    if (h.includes('kimi')) return 'kimi';
    return 'unknown';
  }
  const PLATFORM = detectPlatform();
  const SITE = HOSTS[PLATFORM] || { label: location.hostname, home: location.origin + '/', official: [] };

  function defaultDB() {
    return { schema: 1, createdAt: nowISO(), updatedAt: nowISO(), projects: [], activeProjectId: '', quota: {}, billing: {}, preferences: { autoBackup: false } };
  }
  let db = GM_getValue(DB_KEY, null);
  if (!db || typeof db !== 'object' || !Array.isArray(db.projects)) db = defaultDB();
  db.quota ||= {}; db.billing ||= {}; db.preferences ||= { autoBackup: false };
  db.projects = db.projects.filter(p => p && typeof p === 'object').map(normalizeProject);

  function normalizeProject(p) {
    return {
      id: p.id || uid(), name: p.name || '未命名项目', createdAt: p.createdAt || nowISO(), updatedAt: p.updatedAt || nowISO(),
      summary: p.summary || '', goals: p.goals || '', facts: p.facts || '', decisions: p.decisions || '', nextSteps: p.nextSteps || '', notes: p.notes || '',
      liveTranscript: p.liveTranscript || '', snapshots: Array.isArray(p.snapshots) ? p.snapshots.slice(-MAX_SNAPSHOTS) : [],
      sources: Array.isArray(p.sources) ? p.sources.slice(-200) : [], memoryItems: Array.isArray(p.memoryItems) ? p.memoryItems.filter(m => m && typeof m === 'object').slice(-500).map(m => ({ id: String(m.id || uid()), kind: String(m.kind || '记录').slice(0,30), status: String(m.status || '待核实').slice(0,30), text: String(m.text || '').slice(0,12000), source: String(m.source || '').slice(0,2000), createdAt: m.createdAt || nowISO(), updatedAt: m.updatedAt || nowISO(), confidence: String(m.confidence || '人工确认').slice(0,30), expiresAt: String(m.expiresAt || ''), tags: Array.isArray(m.tags) ? m.tags.slice(0,20).map(String) : [] })) : [], history: Array.isArray(p.history) ? p.history.slice(-50) : []
    };
  }
  function persist() {
    db.updatedAt = nowISO();
    GM_setValue(DB_KEY, db);
    updateHeaderStatus();
  }
  function activeProject() { return db.projects.find(p => p.id === db.activeProjectId) || null; }

  function createProject(name = '新项目') {
    const p = normalizeProject({ id: uid(), name, createdAt: nowISO(), updatedAt: nowISO() });
    db.projects.unshift(p);
    db.activeProjectId = p.id;
    persist();
    renderPanel();
    return p;
  }
  function snapshotTranscript(p, transcript, label = '手动保存') {
    if (!p || !transcript.trim()) return false;
    const content = transcript.slice(-MAX_TRANSCRIPT_CHARS);
    p.liveTranscript = content;
    p.snapshots.push({ id: uid(), at: nowISO(), platform: PLATFORM, label, chars: content.length, content });
    p.snapshots = p.snapshots.slice(-MAX_SNAPSHOTS);
    p.updatedAt = nowISO();
    persist();
    return true;
  }

  function visibleText(el) {
    if (!el) return '';
    const s = (el.innerText || el.textContent || '').replace(/\u00a0/g, ' ').replace(/[\t ]+\n/g, '\n').trim();
    return s;
  }
  function inferRole(el) {
    const meta = [el.getAttribute?.('data-message-author-role'), el.getAttribute?.('data-testid'), el.getAttribute?.('data-role'), el.getAttribute?.('aria-label'), el.getAttribute?.('data-testid'), el.className?.toString?.()].filter(Boolean).join(' ').toLowerCase();
    if (/(user|human|question|prompt|query|self|mine|human-message|user-message)/i.test(meta)) return '用户';
    if (/(assistant|bot|answer|response|model|ai-message|assistant-message)/i.test(meta)) return 'AI';
    return '消息';
  }
  // 各站点适配器只负责优先寻找可见消息容器；选择器是尽力适配，不依赖私有接口。
  const MESSAGE_SELECTORS = {
    deepseek: ['[data-message-author-role]', '[data-testid*="message"]', '[class*="ds-message"]', '[class*="message-content"]', '[class*="chat-message"]'],
    yuanbao: ['[data-testid*="message"]', '[class*="message-item"]', '[class*="chat-message"]', '[class*="agent-chat"] [class*="content"]'],
    doubao: ['[data-testid*="message"]', '[class*="message-content"]', '[class*="chat-message"]', '[class*="message-block"]', '[class*="MessageContent"]'],
    kimi: ['[data-testid*="message"]', '[class*="chat-content-item"]', '[class*="message-content"]', '[class*="chat-message"]', '[class*="MessageContent"]']
  };

  function extractTranscript() {
    const main = $('main') || $('[role="main"]') || document.body;
    const selectors = [...(MESSAGE_SELECTORS[PLATFORM] || []), '[data-message-author-role]', '[data-testid*="message"]', '[class*="message-content"]', '[class*="chat-message"]', '[class*="message-bubble"]', '[class*="MessageContent"]', 'div[class*="markdown"]', 'div[class*="prose"]'];
    let nodes = [];
    for (const sel of selectors) {
      const found = $$(sel, main).filter(el => {
        const t = visibleText(el);
        return t.length >= 2 && t.length <= 25000 && el.getClientRects().length > 0;
      });
      if (found.length) { nodes = found; break; }
    }
    // 仅保留较接近单条消息的容器，避免父容器和子容器重复。
    if (nodes.length) {
      const filtered = nodes.filter(el => {
        const t = visibleText(el);
        const hasNearChild = nodes.some(other => other !== el && el.contains(other) && visibleText(other).length >= Math.min(60, t.length * 0.55));
        return !hasNearChild;
      });
      const seen = new Set();
      const lines = [];
      for (const el of filtered) {
        const t = visibleText(el);
        const key = t.replace(/\s+/g, ' ').slice(0, 4000);
        if (!t || seen.has(key)) continue;
        seen.add(key);
        lines.push(`【${inferRole(el)}】\n${t}`);
      }
      if (lines.length) return lines.join('\n\n');
    }
    // DOM 改版时的保底：读取主内容区可见文本，由用户在保存前检查和编辑。
    return visibleText(main).slice(-MAX_TRANSCRIPT_CHARS);
  }

  function detectLimitNotice() {
    const text = visibleText(document.body).slice(-30000);
    const patterns = [
      /(?:额度|次数|用量|请求).{0,20}(?:已达上限|达到上限|已用完|不足|耗尽)/i,
      /(?:达到|超过|超出).{0,12}(?:限制|上限|最大长度|最大字数)/i,
      /(?:请稍后再试|请新建会话|新建对话后重试|升级会员|升级套餐)/i,
      /(?:too many requests|rate limit|usage limit|quota exceeded|context length)/i
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m) return m[0];
    }
    return '';
  }

  function currentQuotaRecord() {
    const key = `${PLATFORM}:${localDate()}`;
    if (!db.quota[key]) db.quota[key] = { day: localDate(), observedMessages: 0, hashes: [], manualLimit: '', resetAt: '', officialNotice: '', detectedNotice: '', notes: '' };
    return db.quota[key];
  }
  function observeVisibleUserMessages() {
    const q = currentQuotaRecord();
    const t = extractTranscript();
    const blocks = t.split(/\n\n(?=【)/);
    let changed = false;
    for (const b of blocks) {
      if (!b.startsWith('【用户】')) continue;
      const body = b.slice(5).trim();
      if (!body) continue;
      const hash = simpleHash(body.slice(0, 1200));
      if (!q.hashes.includes(hash)) {
        q.hashes.push(hash);
        q.observedMessages += 1;
        changed = true;
      }
    }
    if (q.hashes.length > 2000) q.hashes = q.hashes.slice(-1500);
    const notice = detectLimitNotice();
    if (notice && notice !== q.detectedNotice) { q.detectedNotice = notice; q.detectedAt = nowISO(); changed = true; }
    if (changed) persist();
  }
  function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16);
  }

  function memoryHealth(p) {
    const items = p?.memoryItems || [];
    const active = items.filter(m => m.status !== '已废弃');
    const stale = active.filter(m => {
      const t = Date.parse(m.updatedAt || m.createdAt || '');
      return Number.isFinite(t) && Date.now() - t > 180 * 86400000 && !m.expiresAt;
    });
    const expired = active.filter(m => m.expiresAt && Date.parse(m.expiresAt) < Date.now());
    const duplicate = [];
    const seen = new Map();
    for (const m of active) {
      const key = String(m.text || '').toLowerCase().replace(/[\s，。；：,.!?！？]/g, '').slice(0,100);
      if (!key) continue;
      if (seen.has(key)) duplicate.push([seen.get(key), m]); else seen.set(key, m);
    }
    const conflict = [];
    const groups = new Map();
    for (const m of active) {
      const subject = String(m.text || '').split(/[：:，,。；;]/)[0].replace(/^(用户确认|确认|事实|决定)[：:]?/, '').trim().slice(0,32);
      if (subject.length < 3) continue;
      const arr = groups.get(subject) || []; arr.push(m); groups.set(subject, arr);
    }
    for (const [subject, arr] of groups) {
      const vals = [...new Set(arr.map(x => x.text.trim()))];
      if (vals.length > 1 && arr.length > 1) conflict.push({ subject, items: arr });
    }
    return { stale, expired, duplicate, conflict };
  }
  function extractMemoryCandidates(transcript) {
    const lines = String(transcript || '').split(/\n+/).map(x => x.trim()).filter(x => x.length >= 12 && x.length <= 500);
    const rules = [
      { kind: '决定', re: /(决定|确定|采用|改为|定为|最终方案|不再使用|必须使用)/ },
      { kind: '事实', re: /(用户确认|已经完成|当前.*是|项目名称|文件编号|首都|版本号|日期为)/ },
      { kind: '约束', re: /(必须|不得|不要|不能|禁止|仅限|不允许)/ },
      { kind: '待办', re: /(下一步|待完成|尚未完成|需要继续|接下来|还要)/ },
      { kind: '偏好', re: /(我喜欢|我偏好|以后请|回答时|始终使用|不要使用)/ }
    ];
    const out = []; const seen = new Set();
    for (const line of lines) {
      const clean = line.replace(/^【(?:用户|AI|消息)】\s*/, '').replace(/^[-*•\d.、)）\s]+/, '').trim();
      if (!clean || clean.length < 12) continue;
      const rule = rules.find(r => r.re.test(clean));
      if (!rule) continue;
      const key = clean.toLowerCase().replace(/\s/g,'').slice(0,160);
      if (seen.has(key)) continue; seen.add(key);
      out.push({ kind: rule.kind, status: '待核实', text: clean, source: `从${SITE.label}当前可见聊天提取；需人工核对`, confidence: '机器候选', createdAt: nowISO(), updatedAt: nowISO() });
    }
    return out.slice(-80);
  }
  function estimateContext(text) {
    const chars = String(text || '').length;
    // 粗略估算：中文约1.5字符/token，英文约4字符/token；混合文本采用保守系数。
    const cjk = (String(text || '').match(/[\u3400-\u9fff]/g) || []).length;
    const other = Math.max(0, chars - cjk);
    const tokens = Math.ceil(cjk / 1.5 + other / 4);
    return { chars, tokens, band: tokens > 50000 ? '高' : tokens > 25000 ? '中' : '低' };
  }
  function searchProjectData(p, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const out = [];
    for (const m of p.memoryItems || []) if (`${m.kind} ${m.status} ${m.text} ${m.source}`.toLowerCase().includes(q)) out.push({ type: '记忆', text: m.text, status: m.status });
    for (const snap of p.snapshots || []) if ((snap.content || '').toLowerCase().includes(q)) out.push({ type: '聊天快照', text: (snap.content || '').slice(0,700), status: snap.at || '' });
    for (const [label, val] of [['概要',p.summary],['目标',p.goals],['事实',p.facts],['决定',p.decisions],['待办',p.nextSteps],['备注',p.notes]]) if (String(val || '').toLowerCase().includes(q)) out.push({ type: label, text: val, status: '项目档案' });
    return out.slice(0,60);
  }

  function buildHandoff(p, transcriptOverride = '') {
    if (!p) return '请先创建或选择一个项目，再生成续聊交接内容。';
    const transcript = (transcriptOverride || p.liveTranscript || '').trim();
    const clipped = transcript.length > 22000 ? `（以下为最近内容，前文已截断）\n${transcript.slice(-22000)}` : transcript;
    return [
      `【跨平台项目交接卡｜${p.name}】`,
      `生成时间：${new Date().toLocaleString()}`,
      `原平台：${HOSTS[p.snapshots?.at(-1)?.platform]?.label || SITE.label}`,
      `项目更新时间：${p.updatedAt || '未知'}`,
      `交接快照字符数：${transcript.length}`,
      '',
      '一、项目概要', p.summary || '（尚未填写，请先询问用户）',
      '', '二、目标与边界', p.goals || '（尚未填写）',
      '', '三、已确认事实（不要把推测当事实）', p.facts || '（尚未填写；遇到不确定内容请标注待核实）',
      '', '四、已经作出的决定', p.decisions || '（尚未填写）',
      '', '五、下一步待办', p.nextSteps || '（尚未填写）',
      '', '六、结构化记忆台账（状态和来源优先；废弃项不得当作现行事实）',
      p.memoryItems?.length ? p.memoryItems.map((m,i)=>`${i+1}. [${m.kind||'记录'} / ${m.status||'待核实'}] ${m.text}${m.source?`（来源：${m.source}）`:''}${m.updatedAt?`（更新：${m.updatedAt.slice(0,10)}）`:''}`).join('\n') : '（暂无结构化记忆）',
      '', '七、记忆质量检查', (() => { const h = memoryHealth(p); return `过期：${h.expired.length}；长期未复核：${h.stale.length}；疑似重复：${h.duplicate.length}；疑似冲突组：${h.conflict.length}。请优先复核，不要自动覆盖。`; })(),
      '', '八、补充备注', p.notes || '（无）',
      '', '九、最近聊天记录（供核对，不代表所有历史）', clipped || '（尚未保存聊天快照）',
      '', '【接续要求】',
      '请先阅读交接卡，简短复述你理解的项目现状、已确认事实和下一步。',
      '不要臆造缺失信息；如发现事实冲突，列出冲突并询问用户确认。',
      '继续推进时保留已有编号、文件名、数值、人物和决策，不要擅自重置项目。'
    ].join('\n');
  }

  const PLATFORM_URLS = {
    deepseek: 'https://chat.deepseek.com/',
    yuanbao: 'https://yuanbao.tencent.com/',
    doubao: 'https://www.doubao.com/chat/',
    kimi: 'https://www.kimi.com/'
  };

  // 每个平台独立维护输入框选择器。优先使用平台可见 DOM 特征，通用规则只作兜底。
  const COMPOSER_ADAPTERS = {
    deepseek: {
      selectors: ['textarea[placeholder*="发送"]','textarea[placeholder*="消息"]','textarea[placeholder*="输入"]','[data-testid*="chat-input"]','[contenteditable="true"][data-slate-editor="true"]','[role="textbox"]','textarea','[contenteditable="true"]'],
      hints: /(发送消息|输入消息|给deepseek|deepseek|chat-input|chat_input)/i
    },
    yuanbao: {
      selectors: ['[data-testid*="chat-input"]','[data-testid*="input"] textarea','textarea[placeholder*="输入"]','textarea[placeholder*="消息"]','[contenteditable="true"][data-placeholder]','[contenteditable="true"]','[role="textbox"]','textarea'],
      hints: /(输入.*(问题|内容|消息)|发送|元宝|chat-input|textarea)/i
    },
    doubao: {
      selectors: ['[data-testid*="chat_input"]','[data-testid*="chat-input"]','textarea[placeholder*="发送"]','textarea[placeholder*="输入"]','[contenteditable="true"][data-testid]','[contenteditable="true"]','[role="textbox"]','textarea'],
      hints: /(发送消息|输入.*(问题|内容)|和豆包|豆包|chat_input|chat-input)/i
    },
    kimi: {
      selectors: ['[data-testid*="chat-input"]','[data-testid*="input"] [contenteditable="true"]','[contenteditable="true"][data-placeholder]','[contenteditable="true"]','textarea[placeholder*="输入"]','[role="textbox"]','textarea'],
      hints: /(输入.*(问题|内容|消息)|发送|kimi|chat-input)/i
    }
  };
  const COMMON_COMPOSER_SELECTORS = ['textarea','[contenteditable="true"]','[role="textbox"]','[data-slate-editor="true"]','[data-testid*="chat-input"]','[data-testid*="chat_input"]'];

  function findComposer() {
    const adapter = COMPOSER_ADAPTERS[PLATFORM] || { selectors: [] };
    const selectors = [...adapter.selectors, ...COMMON_COMPOSER_SELECTORS];
    const candidates = new Map();
    selectors.forEach((selector, priority) => {
      // 必须使用 querySelectorAll：同一页面可能同时存在搜索框、隐藏框和聊天输入框。
      for (const el of $$(selector)) {
        if (!el || !el.isConnected || el.disabled || el.readOnly || !el.getClientRects().length) continue;
        if (el.closest('#aicwa-panel') || el.closest('#aicwa-launch')) continue;
        if (el.matches('[type="search"],input[type="search"]')) continue;
        const meta = [el.getAttribute('placeholder'),el.getAttribute('aria-label'),el.getAttribute('data-placeholder'),el.getAttribute('data-testid'),el.getAttribute('class'),el.getAttribute('role')].filter(Boolean).join(' ').toLowerCase();
        if (/(search|搜索|查找)/i.test(meta)) continue;
        const editable = el.matches('textarea,input:not([type]),input[type="text"],[contenteditable="true"],[role="textbox"],[data-slate-editor="true"]');
        if (!editable) continue;
        const rect = el.getBoundingClientRect();
        const hint = adapter.hints?.test(meta) ? 12 : 0;
        const score = 100 - priority + hint + (el.matches('textarea,[contenteditable="true"],[data-slate-editor="true"]') ? 5 : 0) + (el.getAttribute('role') === 'textbox' ? 2 : 0) + Math.min(3,rect.width/300);
        const old = candidates.get(el);
        if (!old || score > old.score) candidates.set(el,{el,score});
      }
    });
    return [...candidates.values()].sort((a,b)=>b.score-a.score)[0]?.el || null;
  }

  function composerText(el) {
    return !el ? '' : ('value' in el ? String(el.value || '').trim() : String(el.innerText || el.textContent || '').trim());
  }

  function fillComposer(el, content) {
    if (!el || !content || composerText(el)) return false;
    el.focus();
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('role') === 'textbox' || el.hasAttribute('data-slate-editor')) {
      let inserted = false;
      try {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        selection.removeAllRanges();
        selection.addRange(range);
        inserted = document.execCommand('insertText',false,content);
      } catch {}
      if (!inserted && !composerText(el)) {
        // 仅在标准编辑命令无效时兜底；随后触发 input 供页面框架感知。
        el.textContent = content;
      }
      el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:content}));
    } else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto,'value')?.set;
      if (setter) setter.call(el,content); else el.value = content;
      el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:content}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
    }
    return composerText(el).length > 0;
  }

  function startPendingAutoFill() {
    const pending = GM_getValue(PENDING_HANDOFF_KEY,null);
    if (!pending || !pending.content || pending.target !== PLATFORM) return;
    if (Date.now() - Number(pending.createdAt || 0) > 10*60*1000) { GM_setValue(PENDING_HANDOFF_KEY,null); return; }
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      const current = GM_getValue(PENDING_HANDOFF_KEY,null);
      if (!current || current.id !== pending.id) { clearInterval(timer); return; }
      const composer = findComposer();
      if (composer) {
        if (composerText(composer)) { clearInterval(timer); toast('检测到输入框已有内容，为避免覆盖，已停止自动填入。'); return; }
        if (fillComposer(composer,pending.content)) {
          clearInterval(timer);
          GM_setValue(PENDING_HANDOFF_KEY,null);
          toast('项目交接内容已自动填入输入框，请检查后手动发送。');
          return;
        }
      }
      if (attempts >= 90) { clearInterval(timer); toast('暂未找到可用输入框。请确认页面已加载，再点助手按钮重试。'); }
    },800);
  }

  function copyText(text) {
    if (typeof GM_setClipboard === 'function') {
      GM_setClipboard(text, 'text');
      toast('已复制到剪贴板');
      return;
    }
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('已复制到剪贴板')).catch(() => toast('复制失败，请手动复制'));
      return;
    }
    toast('当前浏览器不支持自动复制，请手动复制');
  }
  function downloadText(filename, text, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
  function toast(message) {
    let el = $('#aicwa-toast');
    if (!el) { el = document.createElement('div'); el.id = 'aicwa-toast'; document.body.appendChild(el); }
    el.textContent = message; el.classList.add('show');
    clearTimeout(el._timer); el._timer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  let panelOpen = false;
  let activeTab = 'project';
  let autoObserver = null;
  let autoTimer = null;
  let pageObserver = null;
  let pageWatchTimer = null;

  const css = `
  #aicwa-launch{position:fixed;right:18px;bottom:18px;z-index:2147483600;border:0;border-radius:999px;padding:12px 16px;background:#182230;color:#fff;font:600 14px/1.2 system-ui,sans-serif;box-shadow:0 5px 22px #0004;cursor:pointer}
  #aicwa-panel{position:fixed;right:16px;bottom:70px;z-index:2147483600;width:min(410px,calc(100vw - 24px));max-height:calc(100vh - 95px);overflow:auto;background:#fff;color:#1c2430;border:1px solid #d9dee7;border-radius:16px;box-shadow:0 12px 42px #0004;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;display:none}
  #aicwa-panel.open{display:block}#aicwa-panel *{box-sizing:border-box}#aicwa-panel button,#aicwa-panel input,#aicwa-panel textarea,#aicwa-panel select{font:inherit}
  .aicwa-head{position:sticky;top:0;background:#f8fafc;border-bottom:1px solid #e5eaf1;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;z-index:2}
  .aicwa-title{font-weight:750;font-size:15px}.aicwa-sub{font-size:11px;color:#6b7280}.aicwa-close{border:0;background:transparent;font-size:22px;cursor:pointer;color:#555}
  .aicwa-tabs{display:flex;gap:5px;padding:9px 10px;border-bottom:1px solid #edf0f4;position:sticky;top:54px;background:#fff;z-index:1}
  .aicwa-tab{border:1px solid #dbe1e9;background:#fff;color:#374151;border-radius:999px;padding:6px 10px;font-size:12px;cursor:pointer}.aicwa-tab.active{background:#243447;color:#fff;border-color:#243447}
  .aicwa-body{padding:12px;display:grid;gap:10px}.aicwa-row{display:flex;gap:7px;align-items:center;flex-wrap:wrap}.aicwa-row>*{flex:1;min-width:0}
  .aicwa-field{display:grid;gap:4px}.aicwa-field label{font-size:12px;color:#465365;font-weight:650}.aicwa-field input,.aicwa-field textarea,.aicwa-field select{width:100%;border:1px solid #d5dce6;border-radius:8px;padding:8px;background:#fff;color:#17202c;outline:none}.aicwa-field textarea{min-height:64px;resize:vertical}.aicwa-field textarea.tall{min-height:140px}
  .aicwa-btn{border:1px solid #cbd4df;border-radius:8px;padding:8px 10px;background:#f8fafc;color:#243447;cursor:pointer;font-weight:650;font-size:12px}.aicwa-btn.primary{background:#243447;color:#fff;border-color:#243447}.aicwa-btn.danger{color:#a32626;border-color:#e7bcbc;background:#fff8f8}.aicwa-note{font-size:11px;color:#64748b;background:#f7f9fc;border-radius:8px;padding:8px}.aicwa-warning{font-size:11px;color:#854d0e;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px}.aicwa-good{font-size:11px;color:#166534;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:8px}
  .aicwa-memory-list{display:grid;gap:7px}.aicwa-memory-item{border:1px solid #e1e7ef;border-radius:9px;padding:8px;display:grid;gap:5px}.aicwa-memory-meta{display:flex;gap:8px;align-items:center;font-size:11px;color:#64748b}.aicwa-memory-meta strong{color:#263548}.aicwa-memory-meta time{margin-left:auto}.aicwa-memory-text{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}.aicwa-memory-source{font-size:10px;color:#64748b;overflow-wrap:anywhere}
  .aicwa-result{border:1px solid #e1e7ef;border-radius:8px;padding:8px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}.aicwa-link{color:#2456a6;text-decoration:none;font-size:12px}.aicwa-link:hover{text-decoration:underline}.aicwa-stat{border:1px solid #e1e7ef;border-radius:10px;padding:9px}.aicwa-stat strong{display:block;font-size:19px}.aicwa-stat span{font-size:11px;color:#64748b}.aicwa-footer{font-size:10px;color:#8490a0;padding:0 12px 12px}
  #aicwa-toast{position:fixed;left:50%;bottom:22px;transform:translate(-50%,15px);opacity:0;pointer-events:none;transition:.2s;z-index:2147483647;background:#17212f;color:#fff;padding:9px 14px;border-radius:9px;font:13px system-ui;box-shadow:0 4px 18px #0003}#aicwa-toast.show{opacity:1;transform:translate(-50%,0)}
  @media(max-width:520px){#aicwa-panel{right:8px;bottom:64px;width:calc(100vw - 16px);max-height:calc(100vh - 82px)}#aicwa-launch{right:12px;bottom:12px}}
  `;
  const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);

  const launch = document.createElement('button'); launch.id = 'aicwa-launch'; launch.textContent = '连续工作';
  launch.title = '打开 AI 平台连续工作助手'; document.body.appendChild(launch);
  const panel = document.createElement('section'); panel.id = 'aicwa-panel'; panel.setAttribute('aria-label', 'AI平台连续工作助手'); document.body.appendChild(panel);
  launch.addEventListener('click', () => { panelOpen = !panelOpen; panel.classList.toggle('open', panelOpen); if (panelOpen) renderPanel(); });

  function updateHeaderStatus() {
    if (!launch.isConnected) return;
    const p = activeProject();
    launch.textContent = p ? `连续工作 · ${p.name.slice(0,8)}` : '连续工作';
  }
  function field(label, id, value, type = 'textarea', placeholder = '') {
    if (type === 'input') return `<div class="aicwa-field"><label for="${id}">${esc(label)}</label><input id="${id}" value="${esc(value)}" placeholder="${esc(placeholder)}"></div>`;
    if (type === 'select') return `<div class="aicwa-field"><label for="${id}">${esc(label)}</label><select id="${id}">${value}</select></div>`;
    return `<div class="aicwa-field"><label for="${id}">${esc(label)}</label><textarea id="${id}" placeholder="${esc(placeholder)}">${esc(value)}</textarea></div>`;
  }
  function tabButton(id, label) { return `<button class="aicwa-tab ${activeTab===id?'active':''}" data-tab="${id}">${label}</button>`; }
  function projectOptions() {
    const current = db.activeProjectId;
    return `<option value="">— 选择项目 —</option>` + db.projects.map(p => `<option value="${esc(p.id)}" ${p.id===current?'selected':''}>${esc(p.name)} · ${esc(p.updatedAt.slice(0,10))}</option>`).join('');
  }
  function renderMemoryItems(p) {
    const items = (p.memoryItems || []).slice().reverse();
    if (!items.length) return '<div class="aicwa-note">暂无结构化记忆。建议把重要事实、决定和待办逐条录入，并注明来源与状态。</div>';
    return `<div class="aicwa-memory-list">${items.map(m => `<div class="aicwa-memory-item"><div class="aicwa-memory-meta"><strong>${esc(m.kind || '记录')}</strong><span>${esc(m.status || '待核实')}</span><time>${esc((m.updatedAt || '').slice(0,10))}</time></div><div class="aicwa-memory-text">${esc(m.text || '')}</div>${m.source ? `<div class="aicwa-memory-source">来源：${esc(m.source)}</div>` : ''}<button class="aicwa-btn danger" data-memory-delete="${esc(m.id)}">删除此条</button></div>`).join('')}</div>`;
  }

  function renderProjectTab() {
    const p = activeProject() || normalizeProject({ name: '未选择项目' });
    const q = currentQuotaRecord();
    return `<div class="aicwa-body">
      <div class="aicwa-row"><div class="aicwa-field" style="flex:3"><label>当前项目</label><select id="aicwa-project-select">${projectOptions()}</select></div><button class="aicwa-btn" id="aicwa-new-project" style="flex:1;margin-top:18px">＋新建</button></div>
      ${field('项目名称','aicwa-name',p.name,'input','例如：1840战略游戏')}
      ${field('项目概要（长期背景）','aicwa-summary',p.summary,'textarea','项目是什么？目前处于什么阶段？')}
      ${field('目标与边界','aicwa-goals',p.goals,'textarea','最终目标、不可更改的要求、范围边界')}
      ${field('已确认事实（建议标注来源）','aicwa-facts',p.facts,'textarea','一条一行。示例：用户确认：豆包共和国首都为马德里。待核实：……')}
      ${field('已作出的决定','aicwa-decisions',p.decisions,'textarea','记录已经确定的方案、参数、编号，避免新窗口推翻')}
      ${field('下一步待办','aicwa-next',p.nextSteps,'textarea','下一轮应该做什么？按优先级列出')}
      ${field('补充备注','aicwa-notes',p.notes,'textarea','其他需要跨对话保留的信息')}
      <div class="aicwa-field"><label>结构化记忆台账（推荐逐条记录）</label>
        <div class="aicwa-row"><select id="aicwa-memory-kind"><option>事实</option><option>决定</option><option>待办</option><option>偏好</option><option>约束</option><option>风险</option></select><select id="aicwa-memory-status"><option value="已确认">已确认</option><option value="待核实">待核实</option><option value="进行中">进行中</option><option value="已完成">已完成</option><option value="已废弃">已废弃</option></select></div>
        <textarea id="aicwa-memory-text" placeholder="写一条独立、明确、可核对的记忆。例如：用户确认：游戏当前时间为1845年第二季度。"></textarea>
        <input id="aicwa-memory-source" placeholder="来源/依据（例如：用户明确指令、官方文档链接、日期）">
        <button class="aicwa-btn" id="aicwa-memory-add">＋添加记忆条目</button>
        ${renderMemoryItems(p)}
      </div>
      <div class="aicwa-row"><button class="aicwa-btn primary" id="aicwa-save-project">保存项目档案</button><button class="aicwa-btn danger" id="aicwa-delete-project">删除项目</button></div>
      <div class="aicwa-note">记忆准确性原则：本栏由你确认和维护；脚本不会把模型猜测自动升级成事实。每次保存会保留版本记录。</div>
      <div class="aicwa-field"><label>当前页面可见聊天提取预览（保存前可编辑）</label><textarea class="tall" id="aicwa-transcript" placeholder="点击下方“读取当前聊天”提取页面中可见的对话……"></textarea></div>
      <div class="aicwa-row"><button class="aicwa-btn" id="aicwa-read-chat">读取当前聊天</button><button class="aicwa-btn" id="aicwa-save-chat">保存聊天快照</button></div><div class="aicwa-note">保存前可在“智能记忆”查看本地 token 粗估、记忆冲突与过期提醒。页面提取范围受当前已加载内容限制。</div>
      <div class="aicwa-field"><label>自动续聊目标平台</label><select id="aicwa-target-platform">
        <option value="deepseek">DeepSeek</option><option value="yuanbao">腾讯元宝</option><option value="doubao">豆包</option><option value="kimi">Kimi</option>
      </select></div>
      <div class="aicwa-row"><button class="aicwa-btn primary" id="aicwa-auto-handoff">自动填入目标平台</button><button class="aicwa-btn" id="aicwa-copy-handoff">仅复制交接卡</button></div>
      <div class="aicwa-note">自动续聊会一次性填入项目概要、目标边界、已确认事实、决定、待办、结构化记忆、记忆健康摘要、备注和最近聊天快照。为防止误覆盖，不会覆盖已有草稿，也不会自动发送。</div>
      <label class="aicwa-row" style="font-size:12px"><input type="checkbox" id="aicwa-auto-backup" ${db.preferences.autoBackup?'checked':''} style="flex:0 0 auto">允许自动备份当前页面可见聊天（仅本地；默认关闭）</label>
      ${q.detectedNotice ? `<div class="aicwa-warning">检测到疑似平台限制提示：“${esc(q.detectedNotice)}”。建议立即保存聊天快照并生成交接卡。检测只依据页面可见文字，不代表读取了官方额度。</div>` : ''}
    </div>`;
  }
  function renderQuotaTab() {
    const q = currentQuotaRecord();
    const limit = Number(q.manualLimit);
    const hasLimit = Number.isFinite(limit) && limit > 0;
    const percent = hasLimit ? Math.min(100, Math.round(q.observedMessages / limit * 100)) : 0;
    return `<div class="aicwa-body">
      <div class="aicwa-warning">重要：平台没有向脚本开放的官方额度接口不会被臆测。这里的“本地消息数”只是脚本在当前可见页面观察到的用户消息数，不等于官方已用额度，也不保证完整。</div>
      <div class="aicwa-row"><div class="aicwa-stat"><strong>${q.observedMessages}</strong><span>本地观察到的用户消息数 · ${esc(q.day)}</span></div><div class="aicwa-stat"><strong>${hasLimit?`${percent}%`:'未知'}</strong><span>${hasLimit?`你手动填写的上限：${limit}`:'官方免费额度：未读取'}</span></div></div>
      ${field('你从官方页面确认的每日/周期上限（不知道就留空）','aicwa-q-limit',q.manualLimit,'input','例如：50；未知请留空')}
      ${field('你从官方页面确认的恢复时间','aicwa-q-reset',q.resetAt,'input','例如：每日 00:00 / 每周一；未知请留空')}
      ${field('官方原文或限制提示（手动粘贴）','aicwa-q-official',q.officialNotice,'textarea','粘贴平台弹窗或帮助页中的额度规则原文')}
      ${field('个人观察备注','aicwa-q-notes',q.notes,'textarea','例如：12月20日约第N轮后出现提示；不同模型可能不同')}
      <div class="aicwa-row"><button class="aicwa-btn primary" id="aicwa-save-quota">保存额度观察</button><button class="aicwa-btn" id="aicwa-clear-quota">清空今日本地计数</button></div>
      ${q.detectedNotice?`<div class="aicwa-warning">最近检测到：${esc(q.detectedNotice)}<br>时间：${esc(q.detectedAt||'未知')}</div>`:`<div class="aicwa-good">目前未在页面可见文字中检测到明确的额度耗尽提示。</div>`}
      <div class="aicwa-note">脚本不拦截请求、不修改套餐、不绕过限流。平台改变规则时，以账号内实时提示和官方规则为准。</div>
    </div>`;
  }
  function renderMemoryLabTab() {
    const p = activeProject();
    if (!p) return '<div class="aicwa-body"><div class="aicwa-warning">请先创建或选择项目。</div></div>';
    const h = memoryHealth(p);
    const estimate = estimateContext(p.liveTranscript || '');
    const issues = [
      ...h.expired.map(m => `已过期：${m.text}`),
      ...h.stale.map(m => `超过180天未复核：${m.text}`),
      ...h.duplicate.map(pair => `疑似重复：${pair[0].text}`),
      ...h.conflict.map(c => `疑似冲突主题「${c.subject}」：${c.items.map(x=>x.text).join(' / ')}`)
    ];
    return `<div class="aicwa-body">
      <div class="aicwa-note">智能提取只生成“待核实候选”，不会自动把 AI 生成内容升级为事实。冲突检查是启发式提示，必须由你判断；上下文 token 数是粗略估算，不代表平台真实窗口。</div>
      <div class="aicwa-row"><div class="aicwa-stat"><strong>${h.stale.length+h.expired.length}</strong><span>需要复核的记忆</span></div><div class="aicwa-stat"><strong>${h.conflict.length}</strong><span>疑似冲突组</span></div></div>
      <div class="aicwa-row"><div class="aicwa-stat"><strong>${estimate.tokens.toLocaleString()}</strong><span>当前快照估算 token</span></div><div class="aicwa-stat"><strong>${estimate.band}</strong><span>本地容量风险级别</span></div></div>
      <div class="aicwa-field"><label>从当前聊天生成记忆候选（需人工逐条确认）</label><button class="aicwa-btn primary" id="aicwa-extract-candidates">扫描可见聊天并生成候选</button></div>
      <div id="aicwa-candidate-box"></div>
      <div class="aicwa-field"><label>检索本项目记忆、档案与快照</label><input id="aicwa-search" placeholder="输入关键词，例如：1845、马德里、文件编号"><div id="aicwa-search-results"></div></div>
      <div class="aicwa-field"><label>记忆健康检查</label>${issues.length ? issues.slice(0,30).map(x=>`<div class="aicwa-warning">${esc(x)}</div>`).join('') : '<div class="aicwa-good">未发现明显的过期、重复或冲突线索。仍建议定期人工核对。</div>'}</div>
      <div class="aicwa-note">长期未复核阈值：180天。此项仅提醒，不会删除或改写记忆。建议重要事实注明来源、日期和有效期限。</div>
    </div>`;
  }

  function renderBillingTab() {
    const b = db.billing[PLATFORM] || { plan:'', price:'', cycle:'', benefits:'', renewal:'', cancel:'', checkedAt:'', source:'', notes:'' };
    const links = SITE.official.map(x => `<div><a class="aicwa-link" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">↗ ${esc(x.label)}</a></div>`).join('');
    return `<div class="aicwa-body">
      <div class="aicwa-note">本页是个人费用台账，不代表平台给出的官方报价。请把你账号实际购买页看到的价格、额度、续费、退款和限制原文记下来；不同地区、账号、活动和版本可能不同。</div>
      ${field('当前套餐/身份','aicwa-b-plan',b.plan,'input','例如：免费 / Plus / 活动体验')}
      ${field('实际展示价格','aicwa-b-price',b.price,'input','例如：¥99/月；未知请留空')}
      ${field('计费周期与扣款方式','aicwa-b-cycle',b.cycle,'input','例如：连续包月 / 年付一次扣清')}
      ${field('额度与权益（尽量记录数字和适用模型）','aicwa-b-benefits',b.benefits,'textarea','额度、模型、文件、联网、工具等')}
      ${field('自动续费与扣款日期','aicwa-b-renewal',b.renewal,'textarea','是否自动续费、何时扣款、如何关闭')}
      ${field('退款/取消规则','aicwa-b-cancel',b.cancel,'textarea','记录官方协议原文或链接')}
      ${field('核对日期','aicwa-b-checked',b.checkedAt,'input','例如：2026-12-20')}
      ${field('来源链接','aicwa-b-source',b.source,'input','粘贴官方价格页或订单页网址')}
      ${field('其他费用备注','aicwa-b-notes',b.notes,'textarea','促销期限、加油包、地区差异、税费等')}
      <button class="aicwa-btn primary" id="aicwa-save-billing">保存本平台费用记录</button>
      <div class="aicwa-field"><label>官方核对入口</label>${links || '<span class="aicwa-note">暂无已核验的官方链接，请从站内会员/订阅页面进入。</span>'}</div>
    </div>`;
  }
  function renderBackupTab() {
    return `<div class="aicwa-body">
      <div class="aicwa-good">数据仅写入当前浏览器的油猴脚本存储，不会上传到本脚本作者或第三方服务器。建议定期导出 JSON 备份。</div>
      <button class="aicwa-btn primary" id="aicwa-export">导出全部项目、记忆、快照、额度和费用记录（JSON）</button>
      <button class="aicwa-btn" id="aicwa-export-md">导出当前项目交接卡（Markdown）</button>
      <div class="aicwa-field"><label>导入 JSON 备份</label><input type="file" id="aicwa-import-file" accept="application/json,.json"></div>
      <button class="aicwa-btn" id="aicwa-import">导入并合并数据</button>
      <div class="aicwa-note">导入会按项目 ID 合并；同 ID 项目以导入版本覆盖。导入前建议先导出当前数据。请勿把含私人内容的备份上传到公共网盘或发送给陌生人。</div>
      <div class="aicwa-note">当前数据：${db.projects.length} 个项目；${db.projects.reduce((n,p)=>n+p.snapshots.length,0)} 个聊天快照；${db.projects.reduce((n,p)=>n+(p.memoryItems||[]).length,0)} 条结构化记忆；数据库更新时间：${esc(db.updatedAt||'未知')}</div>
      <div class="aicwa-field"><label>数据清理</label><button class="aicwa-btn danger" id="aicwa-delete-all">删除本脚本全部本地数据</button></div>
    </div>`;
  }

  function renderPanel() {
    const p = activeProject();
    panel.innerHTML = `
      <div class="aicwa-head"><div><div class="aicwa-title">AI 平台连续工作助手</div><div class="aicwa-sub">${esc(SITE.label)} · v${VERSION} · 本地存储</div></div><button class="aicwa-close" id="aicwa-close" aria-label="关闭">×</button></div>
      <div class="aicwa-tabs">${tabButton('project','项目记忆')}${tabButton('memory','智能记忆')}${tabButton('quota','额度账本')}${tabButton('billing','费用透明')}${tabButton('backup','备份')}</div>
      ${activeTab==='project'?renderProjectTab():activeTab==='memory'?renderMemoryLabTab():activeTab==='quota'?renderQuotaTab():activeTab==='billing'?renderBillingTab():renderBackupTab()}
      <div class="aicwa-footer">不会读取平台私有接口，不会增加免费次数，不会自动发送消息。智能提取仅生成待核实候选；额度和 token 均非官方实时数据。</div>`;
    bindPanelEvents();
    updateHeaderStatus();
  }

  function saveProjectForm() {
    let p = activeProject();
    if (!p) p = createProject('新项目');
    const oldSummary = p.summary;
    p.name = ($('#aicwa-name')?.value || p.name).trim() || '未命名项目';
    p.summary = $('#aicwa-summary')?.value || '';
    p.goals = $('#aicwa-goals')?.value || '';
    p.facts = $('#aicwa-facts')?.value || '';
    p.decisions = $('#aicwa-decisions')?.value || '';
    p.nextSteps = $('#aicwa-next')?.value || '';
    p.notes = $('#aicwa-notes')?.value || '';
    p.updatedAt = nowISO();
    p.history.push({ at: nowISO(), summary: p.summary.slice(0,500), previousSummary: oldSummary.slice(0,500) });
    p.history = p.history.slice(-30);
    persist(); toast('项目档案已保存');
  }
  function saveBillingForm() {
    db.billing[PLATFORM] = {
      plan: $('#aicwa-b-plan')?.value || '', price: $('#aicwa-b-price')?.value || '', cycle: $('#aicwa-b-cycle')?.value || '',
      benefits: $('#aicwa-b-benefits')?.value || '', renewal: $('#aicwa-b-renewal')?.value || '', cancel: $('#aicwa-b-cancel')?.value || '',
      checkedAt: $('#aicwa-b-checked')?.value || localDate(), source: $('#aicwa-b-source')?.value || '', notes: $('#aicwa-b-notes')?.value || '', updatedAt: nowISO()
    };
    persist(); toast('费用记录已保存');
  }
  function saveQuotaForm() {
    const q = currentQuotaRecord();
    q.manualLimit = $('#aicwa-q-limit')?.value || '';
    q.resetAt = $('#aicwa-q-reset')?.value || '';
    q.officialNotice = $('#aicwa-q-official')?.value || '';
    q.notes = $('#aicwa-q-notes')?.value || '';
    persist(); toast('额度观察记录已保存');
  }
  function bindPanelEvents() {
    $('#aicwa-close')?.addEventListener('click', () => { panelOpen = false; panel.classList.remove('open'); });
    $$('[data-tab]', panel).forEach(b => b.addEventListener('click', () => { activeTab = b.dataset.tab; renderPanel(); }));
    $('#aicwa-project-select')?.addEventListener('change', e => { db.activeProjectId = e.target.value; persist(); renderPanel(); });
    $('#aicwa-new-project')?.addEventListener('click', () => { const n = prompt('给项目起一个名称：', '新项目'); if (n !== null) createProject(n.trim() || '新项目'); });
    $('#aicwa-save-project')?.addEventListener('click', saveProjectForm);
    $('#aicwa-memory-add')?.addEventListener('click', () => {
      let p = activeProject();
      if (!p) { toast('请先创建或选择项目'); return; }
      const text = ($('#aicwa-memory-text')?.value || '').trim();
      if (!text) return toast('先填写记忆内容');
      p.memoryItems ||= [];
      p.memoryItems.push({ id: uid(), kind: $('#aicwa-memory-kind')?.value || '事实', status: $('#aicwa-memory-status')?.value || '待核实', text, source: ($('#aicwa-memory-source')?.value || '').trim(), createdAt: nowISO(), updatedAt: nowISO() });
      p.memoryItems = p.memoryItems.slice(-500); p.updatedAt = nowISO(); persist(); renderPanel(); toast('结构化记忆已添加');
    });
    $$('[data-memory-delete]', panel).forEach(btn => btn.addEventListener('click', () => {
      const p = activeProject(); if (!p) return;
      const id = btn.getAttribute('data-memory-delete');
      p.memoryItems = (p.memoryItems || []).filter(m => m.id !== id); p.updatedAt = nowISO(); persist(); renderPanel(); toast('记忆条目已删除');
    }));
    $('#aicwa-delete-project')?.addEventListener('click', () => {
      const p = activeProject(); if (!p) return toast('当前没有可删除的项目');
      if (!confirm(`确定删除项目“${p.name}”及其本地快照吗？此操作不可撤销。建议先导出备份。`)) return;
      db.projects = db.projects.filter(x => x.id !== p.id); db.activeProjectId = db.projects[0]?.id || ''; persist(); renderPanel(); toast('项目已删除');
    });
    $('#aicwa-read-chat')?.addEventListener('click', () => { $('#aicwa-transcript').value = extractTranscript(); toast('已提取当前页面可见内容，请检查后再保存'); });
    $('#aicwa-save-chat')?.addEventListener('click', () => {
      let p = activeProject(); if (!p) p = createProject(prompt('先为这段聊天创建项目名称：','新项目') || '新项目');
      const text = $('#aicwa-transcript')?.value || extractTranscript();
      if (snapshotTranscript(p, text, '手动聊天快照')) toast('聊天快照已保存到本地'); else toast('没有提取到可保存的聊天内容');
    });
    $('#aicwa-copy-handoff')?.addEventListener('click', () => {
      saveProjectForm(); const p = activeProject();
      const transcript = $('#aicwa-transcript')?.value?.trim();
      if (p && transcript) snapshotTranscript(p, transcript, '续聊前快照');
      copyText(buildHandoff(activeProject(), transcript || ''));
    });
    $('#aicwa-auto-handoff')?.addEventListener('click', () => {
      saveProjectForm();
      const p = activeProject();
      if (!p) return toast('请先创建或选择项目');
      const transcript = ($('#aicwa-transcript')?.value || '').trim() || extractTranscript();
      if (transcript) snapshotTranscript(p,transcript,'自动续聊前快照');
      const target = $('#aicwa-target-platform')?.value || 'deepseek';
      const content = buildHandoff(p,transcript);
      GM_setValue(PENDING_HANDOFF_KEY,{id:uid(),target,content,createdAt:Date.now(),source:PLATFORM});
      const url = PLATFORM_URLS[target];
      if (typeof GM_openInTab === 'function') GM_openInTab(url,{active:true,insert:true});
      else window.open(url,'_blank','noopener');
      toast(`已打开${HOSTS[target].label}，页面就绪后将自动填入完整项目资料。`);
    });
    $('#aicwa-auto-backup')?.addEventListener('change', e => {
      db.preferences.autoBackup = !!e.target.checked; persist();
      if (e.target.checked) startAutoBackup(); else stopAutoBackup();
      toast(e.target.checked ? '自动备份已开启' : '自动备份已关闭');
    });
    $('#aicwa-extract-candidates')?.addEventListener('click', () => {
      const p = activeProject(); if (!p) return;
      const transcript = $('#aicwa-transcript')?.value || extractTranscript();
      const candidates = extractMemoryCandidates(transcript);
      const box = $('#aicwa-candidate-box');
      if (!candidates.length) { box.innerHTML = '<div class="aicwa-note">没有识别到明显的事实、决定、约束、待办或偏好句式。可先在项目记忆页读取聊天。</div>'; return; }
      box.innerHTML = `<div class="aicwa-note">找到 ${candidates.length} 条候选。逐条检查后再添加；默认状态为“待核实”。</div>` + candidates.map((m,i)=>`<div class="aicwa-memory-item"><strong>${esc(m.kind)} · 待核实</strong><div class="aicwa-memory-text">${esc(m.text)}</div><button class="aicwa-btn" data-add-candidate="${i}">加入记忆台账</button></div>`).join('');
      box._candidates = candidates;
      $$('[data-add-candidate]', box).forEach(btn => btn.addEventListener('click', () => {
        const item = box._candidates[Number(btn.dataset.addCandidate)]; if (!item) return;
        p.memoryItems.push({ id: uid(), ...item }); p.memoryItems = p.memoryItems.slice(-500); p.updatedAt = nowISO(); persist(); btn.textContent = '已加入'; btn.disabled = true;
      }));
    });
    $('#aicwa-search')?.addEventListener('input', e => {
      const results = searchProjectData(activeProject(), e.target.value);
      const box = $('#aicwa-search-results');
      box.innerHTML = results.length ? results.map(r=>`<div class="aicwa-result"><strong>${esc(r.type)} · ${esc(r.status)}</strong>\n${esc(r.text)}</div>`).join('') : (e.target.value.trim() ? '<div class="aicwa-note">没有找到匹配内容。</div>' : '');
    });
    $('#aicwa-save-quota')?.addEventListener('click', saveQuotaForm);
    $('#aicwa-clear-quota')?.addEventListener('click', () => {
      if (!confirm('清空今天的本地观察消息计数？不会影响平台账号额度。')) return;
      const q = currentQuotaRecord(); q.observedMessages = 0; q.hashes = []; persist(); renderPanel();
    });
    $('#aicwa-save-billing')?.addEventListener('click', saveBillingForm);
    $('#aicwa-export')?.addEventListener('click', () => {
      const file = { product: 'AI平台连续工作助手', version: VERSION, exportedAt: nowISO(), database: db };
      downloadText(`AI连续工作助手备份_${localDate()}.json`, JSON.stringify(file, null, 2), 'application/json;charset=utf-8');
      toast('备份文件已生成');
    });
    $('#aicwa-export-md')?.addEventListener('click', () => {
      const p = activeProject(); if (!p) return toast('请先选择项目');
      downloadText(`${p.name.replace(/[\\/:*?"<>|]/g,'_')}_交接卡.md`, buildHandoff(p), 'text/markdown;charset=utf-8');
    });
    $('#aicwa-import')?.addEventListener('click', async () => {
      const f = $('#aicwa-import-file')?.files?.[0]; if (!f) return toast('请先选择 JSON 文件');
      try {
        if (f.size > 10 * 1024 * 1024) throw new Error('备份文件超过10MB，请拆分或压缩后再导入');
        const obj = safeParse(await f.text(), null); const incoming = obj?.database || obj;
        if (!incoming || !Array.isArray(incoming.projects)) throw new Error('文件结构不正确');
        const map = new Map(db.projects.map(p => [p.id, p]));
        incoming.projects.forEach(raw => map.set(raw.id || uid(), normalizeProject(raw)));
        db.projects = Array.from(map.values());
        db.quota = { ...db.quota, ...(incoming.quota || {}) };
        db.billing = { ...db.billing, ...(incoming.billing || {}) };
        db.preferences = { ...db.preferences, ...(incoming.preferences || {}) };
        if (!db.activeProjectId && incoming.activeProjectId) db.activeProjectId = incoming.activeProjectId;
        if (!db.projects.some(p => p.id === db.activeProjectId)) db.activeProjectId = db.projects[0]?.id || '';
        persist(); renderPanel(); toast('备份已导入并合并');
      } catch (err) { toast(`导入失败：${err.message}`); }
    });
    $('#aicwa-delete-all')?.addEventListener('click', () => {
      if (!confirm('确定删除本脚本保存的所有项目、快照、额度和费用记录？建议先导出备份。')) return;
      db = defaultDB(); persist(); stopAutoBackup(); renderPanel(); toast('本地数据已清空');
    });
  }

  function startAutoBackup() {
    if (autoObserver) return;
    const target = $('main') || $('[role="main"]') || document.body;
    autoObserver = new MutationObserver(() => {
      clearTimeout(autoTimer);
      autoTimer = setTimeout(() => {
        const p = activeProject(); if (!p || !db.preferences.autoBackup) return;
        const t = extractTranscript();
        if (t && t !== p.liveTranscript) snapshotTranscript(p, t, '自动备份（页面变化）');
        observeVisibleUserMessages();
      }, 3200);
    });
    autoObserver.observe(target, { childList: true, subtree: true, characterData: true });
  }
  function stopAutoBackup() {
    if (autoObserver) autoObserver.disconnect();
    autoObserver = null; clearTimeout(autoTimer);
  }

  // 常驻轻量观察：只读取页面已经显示的文本，用于提示疑似额度/上下文限制和本地消息计数。
  // 不读取网络请求、Cookie、账号私有接口，也不修改站点请求。
  function startPageObserver() {
    if (pageObserver) return;
    pageObserver = new MutationObserver(() => {
      clearTimeout(pageWatchTimer);
      pageWatchTimer = setTimeout(() => {
        observeVisibleUserMessages();
        const notice = detectLimitNotice();
        if (notice) {
          launch.textContent = '⚠ 保存对话';
          launch.style.background = '#854d0e';
        } else {
          launch.style.background = '#182230';
          updateHeaderStatus();
        }
      }, 1300);
    });
    pageObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  // 页面打开时只做可见文字观察，不会主动读取网络请求或账号私有数据。
  setTimeout(() => {
    observeVisibleUserMessages();
    startPageObserver();
    startPendingAutoFill();
    if (db.preferences.autoBackup) startAutoBackup();
    if (detectLimitNotice()) {
      launch.textContent = '⚠ 保存对话';
      launch.style.background = '#854d0e';
    }
  }, 2200);

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('打开 AI 平台连续工作助手', () => { panelOpen = true; panel.classList.add('open'); renderPanel(); });
    GM_registerMenuCommand('打开智能记忆检查', () => { activeTab = 'memory'; panelOpen = true; panel.classList.add('open'); renderPanel(); });
    GM_registerMenuCommand('快速导出全部本地数据', () => downloadText(`AI连续工作助手备份_${localDate()}.json`, JSON.stringify({ product:'AI平台连续工作助手', version:VERSION, exportedAt:nowISO(), database:db }, null, 2), 'application/json;charset=utf-8'));
  }
})();