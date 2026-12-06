# 松管全景 · Songguan Panorama

校园 3D 全景站：7 个 360° 场景 + 一面可以实时留言的「留言墙」。

纯静态站点，无构建步骤，直接放到任意静态托管上即可运行。

---

## 目录结构

```
site/
├── index.html          页面结构（唯一入口）
├── style.css           设计系统与全部样式
├── app.js              全景控制、场景切换、留言墙逻辑
├── vendor/
│   ├── pannellum.js    Pannellum 2.5.6（本地内联版，勿改）
│   ├── pannellum.css
│   └── supabase.js     supabase-js 2.45.4 UMD
├── tiles/              7 个场景的立方体多分辨率瓦片
│   └── s0 … s6/
│       ├── 1/ 2/ 3/    第 1/2/3 级瓦片（512 / 1024 / 2048 立方体）
│       └── fallback/   六个面的低清兜底图
└── thumbs/             底部导航缩略图（640×320）与模糊占位图（96×48）
```

**瓦片规格**：立方体 2048²，单块 512，`levels = [2048, 1024, 512]`，JPEG q90，
路径格式 `/%l/%s%y_%x`，`maxLevel: 3`。全部场景合计约 52 MB。

---

## 本地运行

**必须通过 HTTP 访问**，直接双击 `index.html`（`file://`）会因跨域策略导致瓦片无法加载。

```bash
# 任选其一
python3 -m http.server 8080 --directory site
npx serve site
```

然后打开 <http://localhost:8080/>。

---

## 部署

任意支持静态文件托管的服务都可以，**无需任何服务端**。

| 平台 | 做法 |
| --- | --- |
| GitHub Pages | 把 `site/` 的内容推到仓库根目录，Settings → Pages → 选分支根目录 |
| Netlify / Vercel | 直接拖拽 `site/` 文件夹，无构建命令、发布目录留空 |
| 对象存储（OSS/COS/R2） | 整目录上传，`index.html` 设为默认首页 |

### 建议的缓存策略

瓦片文件名不含哈希，但内容固定不变，可以放心长缓存：

```
/tiles/*    Cache-Control: public, max-age=31536000, immutable
/thumbs/*   Cache-Control: public, max-age=604800
/*.html     Cache-Control: no-cache
```

---

## 留言星河

留言墙（留言星河）使用 Supabase 作为后端，`vendor/supabase.js` 已内置，无需额外依赖。

- 项目地址与 publishable key 写在 `app.js` 顶部的 `SUPABASE` 配置里。
- 数据表 `messages(id, content, created_at, visitor_id)`；昵称存放在 `visitor_id` 文本列（留空即匿名同学）。
- 行级安全策略：匿名用户可读取全部记录、可插入新记录，不能更新或删除。
- 昵称留空时默认写入「匿名同学」，单条最多 140 字，前端有 30 秒软性频率限制。
- 全部文本通过 `textContent` 渲染，天然免疫 XSS。
- 未配置或离线时自动降级为本地演示数据，界面提示「本地模式」。
- 旧表 `wall_messages`（含 13 条开发期演示数据）已弃用、不再被读取；RLS 不允许匿名删除，
  若需物理清空，请在 Supabase Dashboard 的 SQL Editor 执行 `DELETE FROM wall_messages;`。

---

## 交互

| 操作 | 桌面 | 移动端 |
| --- | --- | --- |
| 转动视角 | 拖拽 / ← → ↑ ↓ | 单指拖拽 / 点击屏幕左右两侧 |
| 缩放 | 滚轮 / `+` `-` 按钮 | 双指捏合 / 双击放大 |
| 切换场景 | `[` `]` 或底部胶片条 | 底部胶片条 / 左右滑动 |
| 全屏 | `F` | 右上角按钮 |
| 自动巡览 | 空格 / 「自动巡览」 | 同左 |
| 陀螺仪 | — | 右侧指北按钮（iOS 会请求权限） |
| 键盘说明 | 「?」按钮 | 右上角按钮 |

每个场景的记忆视角保存在 `localStorage`，再次进入会回到上次看的地方。
系统开启「减少动态效果」时，所有飞行动画与自动巡览都会自动关闭。

---

## 修改场景

场景名称、开场视角、看点热点都集中在 `app.js` 的 `SCENES` 数组里：

```js
{ id: 's0', name: '南门大道', yaw: 175, pitch: -10, hfov: 100,
  spots: [ { yaw: 180, pitch: -8, label: '校门' }, … ] }
```

约定：`pitch` 为负表示向下看，`yaw` 为 0 表示正前方，`hfov` 为视野角度（越小越放大）。

替换瓦片时，让新目录满足上面「瓦片规格」即可，不需要改任何代码。

---

## 已知限制

- `tiles/` 有 1000+ 个小文件，部分托管平台对单目录文件数量有限制；上传前建议先打包或换成对象存储。
- 全景渲染依赖 WebGL。极老的设备会退回 Pannellum 的静态立方体贴图模式，此时没有平滑飞行。
- 切换场景后约 1–3 秒内，画面左边缘偶尔会短暂出现一块灰蓝色区域（Chromium 在软件渲染下的合成残影）。它会自行消失，不影响交互；真实 GPU 上未复现。
