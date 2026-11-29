/* ============================================================
   松管全景 · 应用逻辑
   - Pannellum multires 瓦片，逐级加载 + 预取
   - 7 个场景，每个带开场视角与「看点」热点
   - 视角记忆 / 自动巡览 / 陀螺仪 / 沉浸模式 / 键盘
   - 留言墙：Supabase 优先，失败降级为本地存储
   ============================================================ */
(() => {
'use strict';

/* ─────────────── 配置 ─────────────── */

const SUPABASE_URL = 'https://wevrvbolhntrcofeelqt.supabase.co';
const SUPABASE_KEY = 'sb_publishable_GROj-f8SVAqOcdLlPijrVw_f665NmBC';
const TABLE = 'wall_messages';

const STORE_KEY = 'sg.wall.local.v1';
const VIEW_KEY  = 'sg.view.';
const SEEN_KEY  = 'sg.seen.v1';
const RATE_KEY  = 'sg.lastpost.v1';
const RATE_MS   = 30 * 1000;

const LITE_MODE = (navigator.connection && navigator.connection.saveData) ||
  (navigator.connection && /2g/.test(navigator.connection.effectiveType || '')) ||
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* 场景清单：开场视角、看点、文案都按画面逐张校对过 */
const SCENES = [
  {
    id: 's0', name: '南门大道', latin: 'South Gate Ave.',
    desc: '两条林荫路在门前合拢，正对着教学区的中轴。',
    yaw: 175, pitch: -10, hfov: 100,
    spots: [
      { label: '校园正门', yaw: 180, pitch: -12 },
      { label: '湖光天际', yaw: 12,  pitch: -6  },
      { label: '林荫大道', yaw: 95,  pitch: -10 }
    ]
  },
  {
    id: 's1', name: '钟楼环岛', latin: 'Clock Tower',
    desc: '钟楼立在中轴交汇处，一圈弧形楼把它围在中间。',
    yaw: -140, pitch: -8, hfov: 100,
    spots: [
      { label: '钟楼',     yaw: -147, pitch: -2 },
      { label: '中心环岛', yaw: -10,  pitch: -28 },
      { label: '教学街',   yaw: 95,   pitch: -10 }
    ]
  },
  {
    id: 's2', name: '蓝色跑道', latin: 'Blue Track',
    desc: '一整座操场铺着海一般的蓝，看台在树影里张开。',
    yaw: 170, pitch: -12, hfov: 100,
    spots: [
      { label: '观礼看台', yaw: 10,  pitch: -14 },
      { label: '主楼',     yaw: 180, pitch: -8  },
      { label: '绿茵场',   yaw: -60, pitch: -34 }
    ]
  },
  {
    id: 's3', name: '弧形教学楼', latin: 'Crescent Hall',
    desc: '红砖长廊绕成一道新月，屋顶铺满光伏板，围着一汪湖水。',
    yaw: 180, pitch: -12, hfov: 100,
    spots: [
      { label: '弧形楼', yaw: 178, pitch: -6  },
      { label: '环湖',   yaw: 90,  pitch: -14 },
      { label: '教学区', yaw: -40, pitch: -10 }
    ]
  },
  {
    id: 's4', name: '运动场', latin: 'Sports Ground',
    desc: '红砖教学楼贴着跑道，球场和篮架沿着一侧排开。',
    yaw: 45, pitch: -16, hfov: 100,
    spots: [
      { label: '红砖楼', yaw: -45,  pitch: -4  },
      { label: '体育馆', yaw: 135,  pitch: -12 },
      { label: '球场',   yaw: 25,   pitch: -40 }
    ]
  },
  {
    id: 's5', name: '球场群', latin: 'Courts',
    desc: '成排的蓝色球场被宿舍楼与香樟半抱着。',
    yaw: 0, pitch: -20, hfov: 100,
    spots: [
      { label: '球场群', yaw: 20,  pitch: -44 },
      { label: '操场',   yaw: 175, pitch: -12 },
      { label: '滨湖',   yaw: 95,  pitch: -10 }
    ]
  },
  {
    id: 's6', name: '红土跑道', latin: 'Terra Track',
    desc: '红土跑道沿着一片湖摆开，教学楼在树后起伏。',
    yaw: -20, pitch: -16, hfov: 100,
    spots: [
      { label: '红土跑道', yaw: 0,   pitch: -52 },
      { label: '校舍',     yaw: -70, pitch: -8  },
      { label: '湖岸',     yaw: 110, pitch: -10 }
    ]
  }
];

/* ─────────────── 小工具 ─────────────── */

const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const store = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
    catch { return fallback; }
  },
  set(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
  },
  del(key) { try { localStorage.removeItem(key); } catch {} }
};

const debounce = (fn, ms) => {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};

function fmtTime(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const now = Date.now(), diff = (now - d.getTime()) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
  if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
  if (diff < 86400 * 7) return Math.floor(diff / 86400) + ' 天前';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
}

function toast(msg, kind = 'ok') {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'err' ? ' err' : '');
  el.innerHTML = kind === 'err'
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5h.01"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
  const span = document.createElement('span');
  span.textContent = msg;                    // 全部用 textContent，杜绝注入
  el.appendChild(span);
  box.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, 2600);
}

/* ─────────────── 全景查看器 ─────────────── */

const Pano = {
  viewer: null,
  index: -1,
  rotate: false,
  prevYaw: 0,
  loadTimer: 0,
  started: false,

  tileCfg(id) {
    return {
      type: 'multires',
      basePath: `tiles/${id}`,
      multiRes: {
        path: '/%l/%s%y_%x',
        fallbackPath: '/fallback/%s',
        extension: 'jpg',
        tileResolution: 512,
        maxLevel: 3,
        cubeResolution: 2048    // 必须与 tiles/*/config.json 的生成规格一致：2048³ 立方体
      }
    };
  },

  sceneCfg(sc) {
    const saved = store.get(VIEW_KEY + sc.id);
    const useSaved = saved && Math.abs(saved.pitch) <= 85;
    return {
      ...this.tileCfg(sc.id),
      hfov: useSaved ? saved.hfov : sc.hfov,
      yaw: useSaved ? saved.yaw : sc.yaw,
      pitch: useSaved ? saved.pitch : sc.pitch,
      minHfov: 42,
      maxHfov: 118,
      minPitch: -85,
      maxPitch: 85,
      compass: false,
      showControls: false,
      autoLoad: true,
      autoRotate: 0,
      draggable: true,
      mouseZoom: !LITE_MODE,
      doubleClickZoom: true,
      keyboardZoom: false,          // 键盘由本页统一接管
      disableKeyboardCtrl: true,
      backgroundColor: [0,0,0],
      strings: {
        loading: ' ',
        loadError: '全景瓦片加载失败'
      },
      hotSpots: []
    };
  },

  // 等某个场景的瓦片请求安静下来（连续 quiet 毫秒没有新请求）再回调。
  // 用 PerformanceObserver 观察真实网络活动，不依赖任何内部状态。
  waitTilesQuiet(sceneId, done) {
    const QUIET = 420;      // 最后一块瓦片到达后再等这么久
    const CAP = 3000;       // 兜底上限，避免遮罩赖着不走
    let timer = 0, done_ = false, started = Date.now();
    const finish = () => {
      if (done_) return;
      done_ = true;
      clearTimeout(timer);
      try { obs && obs.disconnect(); } catch {}
      done();
    };
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(finish, QUIET);
    };
    let obs = null;
    try {
      obs = new PerformanceObserver(list => {
        let hit = false;
        for (const e of list.getEntries()) {
          if (e.name.indexOf(`/tiles/${sceneId}/`) !== -1) hit = true;
        }
        if (hit) bump();
      });
      obs.observe({ type: 'resource', buffered: true });
    } catch {}
    // 兜底：无论如何都不让遮罩超过 CAP；若一直没有瓦片活动则 700ms 后揭幕
    const hard = setTimeout(finish, CAP);
    setTimeout(() => {
      if (Date.now() - started > 620 && !done_) {
        // 有活动就继续等 quiet，无活动就直接揭
        if (!timer) finish();
      }
    }, 700);
    setTimeout(() => clearTimeout(hard), CAP + 50);
  },

  mount(index) {
    const sc = SCENES[index];
    if (!sc) return;
    this.index = index;

    const veil = $('#scene-veil');
    const sway = this.index;                    // 记录旧索引，用于取模糊缩略图
    if (SCENES[sway]) veil.style.backgroundImage = `url(thumbs/${SCENES[sway].id}-blur.webp)`;
    veil.classList.add('on');
    clearTimeout(this.loadTimer);

    if (this.viewer) {
      try { this.viewer.destroy(); } catch {}
      this.viewer = null;
    }

    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;inset:0';
    $('#pano-host').replaceChildren(host);

    let loaded = false;
    const fail = () => {
      if (loaded) return;
      clearTimeout(this.loadTimer);
      $('#scene-veil').classList.remove('on');
      $('#viewer-fail').classList.add('show');
      this.started = false;
    };

    this.loadTimer = setTimeout(fail, 18000);

    try {
      this.viewer = pannellum.viewer(host, this.sceneCfg(sc));
    } catch (err) {
      console.warn('[pano] init failed', err);
      fail();
      return;
    }

    const onReady = () => {
      loaded = true;
      clearTimeout(this.loadTimer);
      $('#viewer-fail').classList.remove('show');

      // Pannellum 在 multires 下是「逐帧串行上传纹理」的：没上传完的立方体面
      // 会被跳过绘制，于是露出下面尚未更新的像素，看起来就是左边缘那块灰蓝色块。
      // 所以揭幕时机不能按固定时间猜，而要等本场景的瓦片请求真正停下来。
      const hideVeil = () => {
        const v = $('#scene-veil');
        if (!v.classList.contains('on')) return;
        v.classList.remove('on');
        setTimeout(() => { v.style.backgroundImage = ''; }, 400);
      };
      this.waitTilesQuiet(sc.id, hideVeil);

      // 看点热点
      SCENES[this.index].spots.forEach(sp => {
        try { this.viewer.addHotSpot(this.makeSpot(sp)); } catch {}
      });

      if (!this.started) {
        this.started = true;
        const veil = $('#veil');
        veil.classList.add('done');
        setTimeout(() => veil.style.display = 'none', 800);
      }
      if (this.rotate) this.startRotate();

      // 修复「左边缘灰蓝楔形」：Pannellum 在场景切换时，若纹理节点尚未就绪
      // 就完成了首帧，会留下一块没有更新过的纯色区域。实测 resize() 会强制
      // 重建节点缓存并重绘，能 100% 消除它；但必须等纹理真正解码完成之后再调，
      // 太早（<300ms）无效。这里分两拍补一次。
      const v = this.viewer;
      if (!v) return;
      const heal = () => {
        if (this.viewer !== v) return;
        try { v.resize(); } catch {}
      };
      setTimeout(heal, 700);
      setTimeout(heal, 1600);
    };

    // multires 的首帧可能在 new viewer() 内部同步完成，事件会早于注册；
    // 所以既监听 load，也直接查一次 isLoaded()。
    this.viewer.on('load', onReady);
    if (this.viewer.isLoaded && this.viewer.isLoaded()) {
      setTimeout(onReady, 0);
    }

    this.viewer.on('error', () => fail());

    // 视角记忆
    const save = debounce(() => {
      if (!this.viewer) return;
      store.set(VIEW_KEY + SCENES[this.index].id, {
        yaw: this.viewer.getYaw(),
        pitch: this.viewer.getPitch(),
        hfov: this.viewer.getHfov()
      });
    }, 420);
    this.viewer.on('animatefinished', save);
    this.viewer.on('zoomchange', save);
  },

  makeSpot(sp) {
    return {
      id: 'spot-' + sp.label,
      pitch: sp.pitch,
      yaw: sp.yaw,
      cssClass: 'spot-dot',
      createTooltipFunc: (el) => {
        el.setAttribute('type', 'button');
        el.setAttribute('aria-label', '去看：' + sp.label);
        const tip = document.createElement('span');
        tip.className = 'tip';
        tip.textContent = sp.label;
        el.appendChild(tip);
      },
      clickHandlerFunc: () => this.lookAt(sp)
    };
  },

  lookAt(sp) {
    if (!this.viewer) return;
    this.stopRotate();
    // 目标视角把点放在画面中央偏上，留出地面信息
    const hfov = Math.min(Math.max(this.viewer.getHfov(), 62), 78);
    this.viewer.lookAt(sp.pitch + 6, sp.yaw, hfov, 900);
  },

  zoom(dir) {
    if (!this.viewer) return;
    const cur = this.viewer.getHfov();
    const next = Math.min(118, Math.max(42, cur * (dir > 0 ? 0.78 : 1.28)));
    this.viewer.lookAt(undefined, undefined, next, 380);
  },

  pan(dx) {
    if (!this.viewer) return;
    const step = Math.max(12, this.viewer.getHfov() * 0.22);
    this.viewer.setYaw(this.viewer.getYaw() + dx * step, 320);
  },

  tilt(dy) {
    if (!this.viewer) return;
    const step = Math.max(8, this.viewer.getHfov() * 0.14);
    const p = Math.min(85, Math.max(-85, this.viewer.getPitch() + dy * step));
    this.viewer.setPitch(p, 320);
  },

  startRotate() {
    if (!this.viewer) return;
    this.rotate = true;
    this.viewer.startAutoRotate
      ? this.viewer.startAutoRotate(-1.6, this.viewer.getPitch())
      : this.viewer.setYaw(this.viewer.getYaw() + 90, 40000);
    $('#btn-rotate').classList.add('on');
    $('#btn-rotate').setAttribute('aria-pressed', 'true');
  },
  stopRotate() {
    this.rotate = false;
    if (this.viewer) {
      try { this.viewer.stopAutoRotate(); } catch {}
      try { this.viewer.stopMovement(); } catch {}
    }
    $('#btn-rotate').classList.remove('on');
    $('#btn-rotate').setAttribute('aria-pressed', 'false');
  },
  toggleRotate() { this.rotate ? this.stopRotate() : this.startRotate(); }
};

/* ─────────────── 场景导航 ─────────────── */

const pad = n => String(n).padStart(2, '0');
let current = 0;
let autoplay = false;
let autoplayTimer = 0;
const prefetched = new Set();

function preloadThumbs() {
  SCENES.forEach((sc, i) => {
    if (i <= 1) return;
    const img = new Image();
    img.decoding = 'async';
    img.src = `thumbs/${sc.id}.webp`;
  });
}

function prefetchScene(i) {
  const sc = SCENES[(i + SCENES.length) % SCENES.length];
  if (!sc || prefetched.has(sc.id)) return;
  prefetched.add(sc.id);
  // 只预取第 1 级（整景一张小图/六个面），保证切换时不至于白屏
  ['f', 'b', 'l', 'r', 'u', 'd'].forEach(f => {
    const img = new Image();
    img.decoding = 'async';
    img.src = `tiles/${sc.id}/1/${f}0_0.jpg`;
  });
}

function buildNav() {
  const nav = $('#scene-nav');
  nav.replaceChildren();
  SCENES.forEach((sc, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'scene-btn';
    btn.setAttribute('role', 'tab');
    btn.dataset.i = i;
    btn.setAttribute('aria-label', `${sc.name} 全景`);

    const img = document.createElement('img');
    img.src = `thumbs/${sc.id}.webp`;    // 640×320 webp，约 30KB
    img.alt = '';
    img.decoding = 'async';
    img.loading = i < 3 ? 'eager' : 'lazy';

    const txt = document.createElement('span');
    txt.className = 'txt';
    const no = document.createElement('span');
    no.className = 'no'; no.textContent = pad(i + 1);
    const nm = document.createElement('span');
    nm.className = 'nm'; nm.textContent = sc.name;
    txt.append(no, nm);

    const spin = document.createElement('span');
    spin.className = 'loading';

    btn.append(img, txt, spin);
    btn.addEventListener('click', () => go(i));
    nav.appendChild(btn);
  });
  $('#dc-total').textContent = pad(SCENES.length);
}

function syncNav() {
  $$('.scene-btn').forEach((el, i) => {
    const on = i === current;
    el.classList.toggle('active', on);
    el.setAttribute('aria-selected', on ? 'true' : 'false');
    el.tabIndex = on ? 0 : -1;
    if (on && el.scrollIntoView) {
      el.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });
  $('#dc-cur').textContent = pad(current + 1);

  const sc = SCENES[current];
  const head = $('#scene-cap');
  head.classList.add('swap');
  setTimeout(() => {
    $('#sh-idx').textContent = `${pad(current + 1)} / ${pad(SCENES.length)}`;
    $('#sh-name').textContent = sc.name;
    $('#sh-desc').textContent = sc.desc;
    head.classList.remove('swap');
  }, 180);
}

function go(i) {
  if (i === current && Pano.viewer) return;
  current = (i + SCENES.length) % SCENES.length;
  syncNav();
  Pano.mount(current);
  prefetchScene(current + 1);
  if (autoplay) scheduleAutoplay();
  hideHint();
}

function scheduleAutoplay() {
  clearTimeout(autoplayTimer);
  autoplayTimer = setTimeout(() => {
    if (!autoplay) return;
    go(current + 1);
  }, 14000);
}

function toggleAutoplay() {
  autoplay = !autoplay;
  const b = $('#btn-autoplay');
  b.classList.toggle('on', autoplay);
  b.setAttribute('aria-pressed', autoplay ? 'true' : 'false');
  if (autoplay) { scheduleAutoplay(); if (!Pano.rotate) Pano.startRotate(); }
  else { clearTimeout(autoplayTimer); Pano.stopRotate(); }
}

/* ─────────────── 首次提示 / 闲置淡出 ─────────────── */

let hintDone = false;
function hideHint() {
  if (hintDone) return;
  hintDone = true;
  $('#hint').classList.add('hide');
  store.set(SEEN_KEY, true);
}

const isTouch = window.matchMedia('(hover: none)').matches;
let idleTimer = 0;
let idleArmed = false;
function bumpActivity() {
  document.body.classList.remove('idle-ui');
  clearTimeout(idleTimer);
  if (!idleArmed) return;          // 用户还没开始操作时不淡出界面
  if (!isTouch) {
    idleTimer = setTimeout(() => {
      if (!document.body.classList.contains('immersive') && !$('#wall').classList.contains('open')) {
        document.body.classList.add('idle-ui');
      }
    }, 3600);
  }
}

/* ─────────────── 留言墙 ─────────────── */

const Wall = {
  sb: null,
  online: false,
  data: [],
  busy: false,
  opened: false,

  init() {
    if (window.supabase && window.supabase.createClient) {
      try {
        this.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
          auth: { persistSession: false }
        });
      } catch (e) { this.sb = null; }
    }
    this.bind();
  },

  bind() {
    // 移动端把状态条挂到发布按钮下方，桌面端保留在侧栏底部
    this.statusHome = $('#wall-status').parentElement;
    $('#btn-wall').addEventListener('click', () => this.open());
    $('#wall-fab').addEventListener('click', () => this.open());
    $$('[data-close]').forEach(el => el.addEventListener('click', () => this.close()));
    $('#btn-refresh').addEventListener('click', (e) => {
      e.currentTarget.classList.add('spin');
      setTimeout(() => e.currentTarget.classList.remove('spin'), 820);
      this.load(true);
    });
    $('#compose').addEventListener('submit', (e) => { e.preventDefault(); this.post(); });
    $('#f-text').addEventListener('input', () => this.countChars());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('#wall').classList.contains('open')) this.close();
    });
    this.countChars();
  },

  countChars() {
    const t = $('#f-text');
    const n = [...t.value].length;
    const el = $('#counter');
    el.textContent = `${n} / 140`;
    el.classList.toggle('warn', n >= 110 && n < 140);
    el.classList.toggle('full', n >= 140);
    $('#btn-post').disabled = n === 0 || n > 140 || this.busy;
  },

  setStatus(text, online) {
    this.online = !!online;
    const el = $('#wall-status');
    if (!el) return;
    el.classList.toggle('offline', !online);
    const dot = el.querySelector('.dot') || document.createElement('span');
    dot.className = 'dot';
    el.replaceChildren(dot, document.createTextNode(text));
  },

  open() {
    const w = $('#wall');
    if (w.classList.contains('open')) return;
    const st = $('#wall-status');
    if (window.innerWidth <= 860 && st && st.parentElement !== $('.compose')) {
      $('.compose').appendChild(st);
    }
    w.classList.add('open');
    w.setAttribute('aria-hidden', 'false');
    document.body.classList.add('wall-open');
    this.opened = true;
    this.load();
    setTimeout(() => $('#f-nick').focus({ preventScroll: true }), 420);
  },

  close() {
    const w = $('#wall');
    w.classList.remove('open');
    w.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('wall-open');
  },

  async load(force = false) {
    if ($('#notes').children.length) {
      $('#wall-skeleton').hidden = true;
    }
    if (!this.sb) return this.loadLocal();
    try {
      const { data, error } = await this.sb
        .from(TABLE)
        .select('id,nickname,content,pinned,created_at')
        .order('pinned', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw error;
      this.data = data || [];
      this.setStatus('已连接 · 消息实时可见', true);
      this.render();
    } catch (err) {
      console.warn('[wall] remote failed, fallback to local', err);
      this.setStatus('服务暂不可用 · 本地模式', false);
      this.loadLocal();
    }
  },

  localList() {
    return store.get(STORE_KEY, []);
  },

  loadLocal() {
    this.data = this.localList().slice().sort((a, b) => {
      return (b.pinned - a.pinned) || (new Date(b.created_at) - new Date(a.created_at));
    });
    this.sb = null;
    $('#btn-post span').textContent = '存到本地';
    this.render();
  },

  render() {
    const notes = $('#notes');
    const empty = $('#wall-empty');
    const sk = $('#wall-skeleton');
    sk.hidden = true;
    notes.replaceChildren();

    const list = this.data;
    $('#wall-total').textContent = `${list.length} 条留言`;
    const badge = $('#wall-count-badge'), fabN = $('#wall-fab-n');
    if (list.length) {
      badge.hidden = false; badge.textContent = list.length > 99 ? '99+' : list.length;
      fabN.hidden = false; fabN.textContent = list.length > 99 ? '99+' : list.length;
    } else {
      badge.hidden = true; fabN.hidden = true;
    }

    if (!list.length) {
      notes.hidden = true;
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    notes.hidden = false;

    const frag = document.createDocumentFragment();
    list.forEach((m, i) => frag.appendChild(this.noteEl(m, i)));
    notes.appendChild(frag);
  },

  noteEl(m, i) {
    const nick = (m.nickname || '').trim() || '匿名同学';
    const el = document.createElement('article');
    el.className = 'note' + (m.pinned ? ' pinned' : '');

    const top = document.createElement('div');
    top.className = 'top';

    const av = document.createElement('div');
    av.className = 'avatar a' + ((i % 5) + 1);
    av.textContent = [...nick][0] || '匿';

    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = nick;

    const when = document.createElement('span');
    when.className = 'when';
    when.textContent = fmtTime(m.created_at);

    top.append(av, who, when);
    el.appendChild(top);

    if (m.pinned) {
      const pin = document.createElement('div');
      pin.className = 'pin';
      pin.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 3h6l-1 6 3 3H7l3-3-1-6Z"/></svg>';
      pin.appendChild(document.createTextNode('精选'));
      el.appendChild(pin);
    }

    const body = document.createElement('div');
    body.className = 'body';
    body.textContent = m.content;          // 纯文本渲染，杜绝 XSS
    el.appendChild(body);
    return el;
  },

  async post() {
    if (this.busy) return;
    const text = $('#f-text').value.trim();
    const nick = $('#f-nick').value.trim();
    const len = [...text].length;

    if (!len) { toast('写点什么再发送吧', 'err'); $('#f-text').focus(); return; }
    if (len > 140) { toast('超出 140 字了', 'err'); return; }

    const last = store.get(RATE_KEY, 0);
    if (Date.now() - last < RATE_MS) {
      const wait = Math.ceil((RATE_MS - (Date.now() - last)) / 1000);
      toast(`刚刚留过一条，${wait} 秒后再来`, 'err');
      return;
    }

    this.busy = true;
    const btn = $('#btn-post');
    btn.disabled = true;
    btn.querySelector('span').textContent = '发送中…';

    const row = { nickname: nick || null, content: text };

    const finish = (ok, msg) => {
      this.busy = false;
      btn.querySelector('span').textContent = this.sb ? '写到墙上' : '存到本地';
      this.countChars();
      if (ok) {
        store.set(RATE_KEY, Date.now());
        toast(msg);
      } else {
        toast(msg, 'err');
      }
    };

    if (this.sb) {
      try {
        const { data, error } = await this.sb.from(TABLE).insert(row).select().single();
        if (error) throw error;
        $('#f-text').value = '';
        this.data.unshift(data);
        this.render();
        const first = $('#notes .note');
        if (first) { first.classList.add('fresh'); first.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
        finish(true, '已经挂到墙上了');
      } catch (err) {
        console.warn('[wall] insert failed', err);
        finish(false, '发送失败，稍后再试一次');
      }
      return;
    }

    // 本地模式
    const item = {
      id: 'local-' + Date.now(),
      nickname: nick || null,
      content: text,
      pinned: false,
      created_at: new Date().toISOString()
    };
    const list = this.localList();
    list.push(item);
    store.set(STORE_KEY, list.slice(-200));
    $('#f-text').value = '';
    this.data.unshift(item);
    this.render();
    const first = $('#notes .note');
    if (first) first.classList.add('fresh');
    finish(true, '已存到本机（服务恢复后可重发）');
  }
};

/* ─────────────── 交互绑定 ─────────────── */

function bindViewerControls() {
  $('#btn-rotate').addEventListener('click', () => {
    Pano.toggleRotate();
    // 手动环绕时暂停自动巡览的轮转，避免互相打架
    if (autoplay) scheduleAutoplay();
  });
  $('#btn-zoom-in').addEventListener('click', () => Pano.zoom(1));
  $('#btn-zoom-out').addEventListener('click', () => Pano.zoom(-1));
  $('#btn-prev').addEventListener('click', () => go(current - 1));
  $('#btn-next').addEventListener('click', () => go(current + 1));
  $('#btn-autoplay').addEventListener('click', toggleAutoplay);

  $('#btn-full').addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    $('#btn-full').classList.toggle('on', !!document.fullscreenElement);
  });

  $('#btn-immerse').addEventListener('click', () => {
    document.body.classList.toggle('immersive');
  });
  $('#immersive-exit').addEventListener('click', () => {
    document.body.classList.remove('immersive');
  });

  // 陀螺仪（iOS 需要用户手势里申请权限）
  const orientBtn = $('#btn-orient');
  const hasOrient = 'DeviceOrientationEvent' in window;
  if (hasOrient && isTouch) orientBtn.hidden = false;
  orientBtn.addEventListener('click', async () => {
    if (!Pano.viewer) return;
    const active = orientBtn.classList.contains('on');
    if (active) {
      Pano.viewer.getContainer?.();
      // Pannellum 没暴露关闭接口，直接重载当前场景恢复
      orientBtn.classList.remove('on');
      orientBtn.setAttribute('aria-pressed', 'false');
      Pano.mount(current);
      return;
    }
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' &&
          typeof DeviceOrientationEvent.requestPermission === 'function') {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') { toast('没有拿到陀螺仪权限', 'err'); return; }
      }
      Pano.viewer.startOrientation?.();
      orientBtn.classList.add('on');
      orientBtn.setAttribute('aria-pressed', 'true');
    } catch {
      toast('这台设备用不了陀螺仪', 'err');
    }
  });

  // 快捷键面板
  const keys = $('#keys');
  const closeKeys = () => keys.classList.remove('show');
  $('#btn-keys').addEventListener('click', () => keys.classList.toggle('show'));
  keys.addEventListener('click', (e) => { if (e.target === keys) closeKeys(); });

  // 首次提示
  if (!store.get(SEEN_KEY, false)) {
    setTimeout(() => { if (!hintDone) $('#hint').classList.remove('hide'); }, 1200);
    setTimeout(hideHint, 9000);
  } else {
    $('#hint').classList.add('hide');
    hintDone = true;
  }

  // 活动检测（闲置淡出）
  ['pointermove', 'pointerdown', 'wheel', 'touchstart', 'keydown'].forEach(ev =>
    window.addEventListener(ev, bumpActivity, { passive: true }));
  // 第一次真实操作之后才启用闲置淡出
  ['pointerdown', 'wheel', 'touchstart', 'keydown'].forEach(ev =>
    window.addEventListener(ev, () => { idleArmed = true; bumpActivity(); }, { passive: true, once: false }));
  // 指针停在界面元素上时不做淡出
  ['#topbar', '#dock', '#tools', '#wall-fab', '#scene-cap'].forEach(sel => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('pointerenter', bumpActivity);
    el.addEventListener('pointermove', bumpActivity);
  });
  bumpActivity();

  // 触摸左右滑切场景（在画布边缘 22% 区域）
  bindEdgeSwipe();
}

function bindEdgeSwipe() {
  const host = $('#pano-host');
  let sx = 0, sy = 0, t = 0, edge = 0;
  host.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    t = Date.now();
    const w = window.innerWidth;
    edge = sx < w * 0.18 ? -1 : sx > w * 0.82 ? 1 : 0;
  }, { passive: true });
  host.addEventListener('touchend', (e) => {
    if (!edge || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    if (Date.now() - t > 700) return;
    if (Math.abs(dx) < 56 || Math.abs(dy) > Math.abs(dx) * 0.7) return;
    // 左边缘往右拖 = 上一个；右边缘往左拖 = 下一个
    go(current + (dx * edge > 0 ? -1 : 1));
  }, { passive: true });
}

function toggleFullscreen() {
  const el = document.documentElement;
  if (!document.fullscreenElement) {
    (el.requestFullscreen || el.webkitRequestFullscreen || (() => {})).call(el).catch?.(() => {});
  } else {
    (document.exitFullscreen || document.webkitExitFullscreen || (() => {})).call(document);
  }
}

document.addEventListener('keydown', (e) => {
  const t = e.target;
  const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  if (typing) return;
  if ($('#wall').classList.contains('open')) return;

  const k = e.key;
  if (k === '?') { $('#keys').classList.toggle('show'); return; }
  if (k === 'Escape') {
    $('#keys').classList.remove('show');
    document.body.classList.remove('immersive');
    return;
  }
  if (e.shiftKey && (k === 'ArrowRight' || k === 'ArrowLeft')) {
    e.preventDefault(); go(current + (k === 'ArrowRight' ? 1 : -1)); return;
  }
  switch (k) {
    case 'ArrowRight': e.preventDefault(); Pano.pan(1); break;
    case 'ArrowLeft':  e.preventDefault(); Pano.pan(-1); break;
    case 'ArrowUp':    e.preventDefault(); Pano.tilt(1); break;
    case 'ArrowDown':  e.preventDefault(); Pano.tilt(-1); break;
    case '+': case '=': e.preventDefault(); Pano.zoom(1); break;
    case '-': case '_': e.preventDefault(); Pano.zoom(-1); break;
    case '[': e.preventDefault(); go(current - 1); break;
    case ']': e.preventDefault(); go(current + 1); break;
    case 'r': case 'R': Pano.toggleRotate(); break;
    case 'f': case 'F': toggleFullscreen(); break;
    case 'i': case 'I': document.body.classList.toggle('immersive'); break;
    case 'w': case 'W': Wall.open(); break;
    default: break;
  }
});

/* ─────────────── 启动 ─────────────── */

function boot() {
  if (!window.pannellum) {
    $('#viewer-fail').classList.add('show');
    $('#veil').style.display = 'none';
    return;
  }
  buildNav();
  bindViewerControls();
  Wall.init();
  preloadThumbs();

  // file:// 直开：浏览器把本地图片一律视为跨域资源——瓦片要么被 crossOrigin 拦截，
  // 要么喂进 WebGL 时 texImage2D 抛 SecurityError，画面只会全黑。
  // 这不是瓦片缺失，等 18 秒超时也等不来结果，直接揭幕并给出可操作的提示。
  if (location.protocol === 'file:') {
    $('#veil').style.display = 'none';
    const reason = $('#fail-reason');
    if (reason) reason.textContent =
      '当前页面是直接双击打开的本地文件（地址栏以 file:// 开头），浏览器以跨域为由拦截了全部全景瓦片——页面本身没有问题，换用下面的方式打开即可。';
    $('#viewer-fail').classList.add('show');
    return;
  }

  go(0);

  // 首帧进度环：用缩略图占位 + 渐进推进（真实瓦片无进度事件）
  const prog = $('#veil-prog');
  const total = 147.65;
  let p = 0;
  const tick = setInterval(() => {
    p = Math.min(0.9, p + (0.9 - p) * 0.12 + 0.02);
    prog.style.strokeDashoffset = String(total * (1 - p));
    if (p >= 0.895) clearInterval(tick);
  }, 220);

  // 底图先垫上，避免纯黑
  $('#veil-bg').style.backgroundImage = `url(thumbs/${SCENES[0].id}-blur.webp)`;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}

  // 暴露给外部/调试使用
  window.Pano = Pano;
})();
