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
/* 留言数据表：用旧站签名墙的 messages 表（无 nickname/pinned/hidden 列，
   昵称存在 visitor_id 文本列里）。wall_messages 表已被弃用——它的 13 条
   开发期演示数据不再被读取；RLS 不允许匿名删除，若要物理清空需用
   Supabase Dashboard 或 service role key 执行 DELETE FROM wall_messages。 */
const TABLE = 'messages';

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
    id: 's0', name: '南门校门口', latin: 'South Gate',
    desc: '两条林荫路在门前合拢，正对着教学区的中轴。',
    yaw: 175, pitch: -10, hfov: 100,
    spots: [
      { label: '校园正门', yaw: 180, pitch: -12 },
      { label: '湖光天际', yaw: 12,  pitch: -6  },
      { label: '林荫大道', yaw: 95,  pitch: -10 }
    ]
  },
  {
    id: 's1', name: '钟楼广场', latin: 'Clock Tower Plaza',
    desc: '一进门便望见钟楼立在中轴交汇处，一圈弧形楼把它围在中间。',
    yaw: -140, pitch: -8, hfov: 100,
    spots: [
      { label: '钟楼',     yaw: -147, pitch: -2 },
      { label: '中心环岛', yaw: -10,  pitch: -28 },
      { label: '教学街',   yaw: 95,   pitch: -10 }
    ]
  },
  {
    id: 's2', name: '绿茵操场', latin: 'Grand Field',
    desc: '一整座操场铺着海一般的蓝，看台在树影里张开。',
    yaw: 170, pitch: -12, hfov: 100,
    spots: [
      { label: '观礼看台', yaw: 10,  pitch: -14 },
      { label: '主楼',     yaw: 180, pitch: -8  },
      { label: '绿茵场',   yaw: -60, pitch: -34 }
    ]
  },
  {
    id: 's3', name: '南区广场', latin: 'South Plaza',
    desc: '红砖长廊围出一泓湖水，初二初三的教室就排在这道新月里。',
    yaw: 180, pitch: -12, hfov: 100,
    spots: [
      { label: '初二初三楼', yaw: 178, pitch: -6  },
      { label: '环湖',   yaw: 90,  pitch: -14 },
      { label: '教学区', yaw: -40, pitch: -10 }
    ]
  },
  {
    id: 's4', name: '小运动场', latin: 'Small Field',
    desc: '红砖教学楼贴着跑道，球场和篮架沿着一侧排开。',
    yaw: 45, pitch: -16, hfov: 100,
    spots: [
      { label: '红砖楼', yaw: -45,  pitch: -4  },
      { label: '体育馆', yaw: 135,  pitch: -12 },
      { label: '球场',   yaw: 25,   pitch: -40 }
    ]
  },
  {
    id: 's5', name: '宿舍区', latin: 'Dormitory Court',
    desc: '成排的蓝色球场被宿舍楼与香樟半抱着，楼下卧着一座羽毛球馆。',
    yaw: 0, pitch: -20, hfov: 100,
    spots: [
      { label: '球场群', yaw: 20,  pitch: -44 },
      { label: '宿舍楼群', yaw: 175, pitch: -12 },
      { label: '滨湖',   yaw: 95,  pitch: -10 }
    ]
  },
  {
    id: 's6', name: '学生食堂', latin: 'The Canteen',
    desc: '红土跑道沿湖铺开，饭堂与初二初三的教学楼在树后错落。',
    yaw: -20, pitch: -16, hfov: 100,
    spots: [
      { label: '红土跑道', yaw: 0,   pitch: -52 },
      { label: '初二初三教室', yaw: -70, pitch: -8  },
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

/* ─────────────── 留言星河 ─────────────── */

const Wall = {
  sb: null,
  online: false,
  data: [],
  busy: false,
  queue: [],          // 下落队列（洗牌后的 data 快照）
  fallTimer: 0,       // 下落节拍器
  stars: null,        // 星空渲染句柄 { stop }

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
    $('#btn-wall').addEventListener('click', () => this.open());
    $('#wall-fab').addEventListener('click', () => this.open());
    $$('[data-close]').forEach(el => el.addEventListener('click', () => this.close()));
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
    w.classList.add('open');
    w.setAttribute('aria-hidden', 'false');
    document.body.classList.add('wall-open');
    this.load();
    this.startShow();
    if (!isTouch) {
      setTimeout(() => $('#f-text').focus({ preventScroll: true }), 480);
    }
  },

  close() {
    const w = $('#wall');
    w.classList.remove('open');
    w.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('wall-open');
    this.stopShow();
  },

  async load() {
    if (!this.sb) return this.loadLocal();
    try {
      const { data, error } = await this.sb
        .from(TABLE)
        .select('id,content,created_at,visitor_id')
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw error;
      this.data = data || [];
      this.setStatus('已连接 · 留言会实时化作流星', true);
      this.afterData();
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
    this.afterData();
  },

  /* 数据就绪后：更新计数 + 刷新队列/静态视图 */
  afterData() {
    this.updateCounts();
    if ($('#wall').classList.contains('open')) {
      if (LITE_MODE) this.renderStatic();
      else this.queue = this.shuffle(this.data.slice());
    }
  },

  updateCounts() {
    const n = this.data.length;
    $('#wall-total').textContent = n ? String(n) : '—';
    const badge = $('#wall-count-badge'), fabN = $('#wall-fab-n');
    if (n) {
      badge.hidden = false; badge.textContent = n > 99 ? '99+' : n;
      fabN.hidden = false; fabN.textContent = n > 99 ? '99+' : n;
    } else {
      badge.hidden = true; fabN.hidden = true;
    }
  },

  /* ── 星河编排 ── */

  startShow() {
    if (LITE_MODE) {
      $('#wall').classList.add('static');
      this.renderStatic();
      return;
    }
    this.startStars();
    this.queue = this.shuffle(this.data.slice());
    this.fallTimer = setInterval(() => this.tickFall(), 1900);
    // 开幕三连星
    this.spawnNote(this.nextMsg());
    setTimeout(() => this.spawnNote(this.nextMsg()), 600);
    setTimeout(() => this.spawnNote(this.nextMsg()), 1300);
  },

  stopShow() {
    clearInterval(this.fallTimer);
    this.fallTimer = 0;
    if (this.stars) { this.stars.stop(); this.stars = null; }
    $('#wall-fall').replaceChildren();
    const grid = $('#static-notes');
    if (grid) grid.remove();
    $('#wall').classList.remove('static');
  },

  shuffle(a) {
    const r = a.slice();
    for (let i = r.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [r[i], r[j]] = [r[j], r[i]];
    }
    return r;
  },

  nextMsg() {
    if (!this.queue.length) this.queue = this.shuffle(this.data.slice());
    return this.queue.shift() || null;
  },

  tickFall() {
    if ($('#wall-fall').childElementCount > 16) return;   // 满屏上限，保持星空通透
    this.spawnNote(this.nextMsg());
  },

  spawnNote(m, fresh = false) {
    if (!m) return;
    const layer = $('#wall-fall');
    if (!layer) return;
    const vw = layer.clientWidth || window.innerWidth;

    const el = document.createElement('div');
    el.className = 'fall-note' + (fresh ? ' fresh' : '');
    const w = Math.round(Math.min(fresh ? 320 : 210 + Math.random() * 110, vw - 28));
    const xMax = Math.max(2, 94 - (w / vw) * 100);
    el.style.setProperty('--x', (2 + Math.random() * xMax).toFixed(2) + '%');
    el.style.setProperty('--w', w + 'px');
    el.style.setProperty('--fall', (fresh ? 13 : 10 + Math.random() * 7).toFixed(2) + 's');
    el.style.setProperty('--delay', fresh ? '0s' : (Math.random() * 1.2).toFixed(2) + 's');
    el.style.setProperty('--sway', ((Math.random() - 0.5) * 90).toFixed(1) + 'px');
    el.style.setProperty('--swaydur', (4.5 + Math.random() * 3).toFixed(2) + 's');
    el.style.setProperty('--rot', ((Math.random() - 0.5) * 5).toFixed(2) + 'deg');
    el.style.setProperty('--op', (0.82 + Math.random() * 0.18).toFixed(2));

    const swing = document.createElement('div');
    swing.className = 'swing';
    swing.appendChild(this.noteEl(m, this.data.indexOf(m)));
    el.appendChild(swing);
    layer.appendChild(el);
    setTimeout(() => el.remove(), 22000);
  },

  /* ── 星空：缓慢漂移的星 + 偶发流星 ── */

  startStars() {
    const canvas = $('#wall-stars');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let W = 0, H = 0, raf = 0;
    let stars = [];
    let shoots = [];
    let nextShoot = performance.now() + 2400;

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      W = canvas.clientWidth; H = canvas.clientHeight;
      canvas.width = Math.max(1, W * dpr);
      canvas.height = Math.max(1, H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round(Math.min(180, (W * H) / 8500));
      stars = Array.from({ length: n }, () => ({
        x: Math.random() * W, y: Math.random() * H,
        r: 0.3 + Math.random() * 1.4,
        a: 0.22 + Math.random() * 0.55,
        tw: 0.4 + Math.random() * 1.7,   // 闪烁角速度
        ph: Math.random() * Math.PI * 2,
        vy: 2 + Math.random() * 5,       // 每秒下漂像素
        vx: -(Math.random() * 2)
      }));
    };
    resize();
    window.addEventListener('resize', resize);

    const draw = (t) => {
      const dts = 0.016;                 // 按帧计的近似步长（视觉用，无需精确）
      ctx.clearRect(0, 0, W, H);

      for (const s of stars) {
        s.x += s.vx * dts; if (s.x < -2) s.x = W + 2;
        s.y += s.vy * dts; if (s.y > H + 2) s.y = -2;
        const a = Math.max(0, s.a * (0.66 + 0.34 * Math.sin(t * 0.001 * s.tw + s.ph)));
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(205, 224, 255, ${a.toFixed(3)})`;
        ctx.fill();
      }

      if (t > nextShoot) {
        nextShoot = t + 5200 + Math.random() * 8000;
        const dir = Math.random() < 0.5 ? 1 : -1;
        shoots.push({
          x: W * (0.25 + Math.random() * 0.5),
          y: H * (0.05 + Math.random() * 0.2),
          vx: dir * (420 + Math.random() * 260),
          vy: 260 + Math.random() * 160,
          life: 0.9, max: 0.9
        });
      }
      shoots = shoots.filter(sh => {
        sh.life -= dts;
        if (sh.life <= 0) return false;
        sh.x += sh.vx * dts; sh.y += sh.vy * dts;
        const fade = Math.sin((sh.life / sh.max) * Math.PI);
        const tx = sh.x - sh.vx * 0.13, ty = sh.y - sh.vy * 0.13;
        const grad = ctx.createLinearGradient(sh.x, sh.y, tx, ty);
        grad.addColorStop(0, `rgba(195, 236, 255, ${(0.85 * fade).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(195, 236, 255, 0)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sh.x, sh.y); ctx.lineTo(tx, ty);
        ctx.stroke();
        return true;
      });

      raf = requestAnimationFrame(draw);
    };

    const stop = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      ctx.clearRect(0, 0, W, H);
    };
    this.stars = { stop };
    raf = requestAnimationFrame(draw);
  },

  /* ── 静态降级（减弱动效偏好）：网格视图 ── */

  renderStatic() {
    let grid = $('#static-notes');
    if (!grid) {
      grid = document.createElement('div');
      grid.id = 'static-notes';
      $('#wall').appendChild(grid);
    }
    grid.replaceChildren();
    if (!this.data.length) {
      const empty = document.createElement('p');
      empty.className = 'static-empty';
      empty.textContent = '这片星空还空着，第一颗星留给你。';
      grid.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    this.data.forEach((m, i) => frag.appendChild(this.noteEl(m, i)));
    grid.appendChild(frag);
  },

  noteEl(m, i) {
    // 兼容两种来源：本地模式的行有 nickname 字段；messages 表的行把昵称放在 visitor_id
    const nick = String(m.nickname || m.visitor_id || '').trim() || '匿名同学';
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

    // messages 表没有 nickname 列，昵称写入 visitor_id 文本列
    const row = { content: text, visitor_id: nick || null };

    const finish = (ok, msg) => {
      this.busy = false;
      btn.querySelector('span').textContent = this.sb ? '投进星河' : '存到本地';
      this.countChars();
      if (ok) {
        store.set(RATE_KEY, Date.now());
        toast(msg);
      } else {
        toast(msg, 'err');
      }
    };

    const afterPosted = (item) => {
      this.data.unshift(item);
      this.updateCounts();
      if ($('#wall').classList.contains('open')) {
        if (LITE_MODE) this.renderStatic();
        else this.spawnNote(item, true);   // 你的留言立刻化作高亮流星滑落
      }
    };

    if (this.sb) {
      try {
        let res = await this.sb.from(TABLE).insert(row).select().single();
        // 若 RLS 政策限制 visitor_id（插入会因行级安全被拒），自动降级为匿名重发，
        // 保证留言总能发出去
        if (res.error && /row-level|policy|rls/i.test(String(res.error.message || res.error.code || ''))) {
          res = await this.sb.from(TABLE).insert({ content: text }).select().single();
        }
        const { data, error } = res;
        if (error) throw error;
        $('#f-text').value = '';
        afterPosted(data);
        finish(true, '已投进星河 ✦');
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
    afterPosted(item);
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

  // 支持 #wall 直达留言星河（方便测试与分享）
  if (location.hash === '#wall') {
    setTimeout(() => Wall.open(), 700);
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
