# Pilot Range — 白模 3D FPS 运动试验场

一个白模（blockout）3D FPS：一把步枪、一条清晰的训练路线，核心是 Titanfall 2 风格的高速运动——
**滑铲、蹬墙跑（wallrun）、墙踢、二段跳**。

```bash
pnpm dev                 # 开发预览
pnpm build               # 构建 dist
pnpm preview             # 预览已构建产物
pnpm test                # 运动状态机 / 关卡探针行为测试
pnpm typecheck           # tsc --noEmit
```

## 操作

| 输入 | 动作 |
|:--|:--|
| 点击画面 | 获取指针锁定（未锁定时不响应视角/射击） |
| `W A S D` | 移动 |
| `Shift` | **切换**走 / 跑（点一次跑 8.6 m/s，再点一次走 5.8 m/s，不需要按住） |
| `Space` | 跳跃 / 空中再按一次二段跳 / 贴墙时墙踢 |
| `Ctrl` 或 `C` | 下蹲；高速移动中按下触发滑铲 |
| 鼠标 | 视角 |
| 左键 | 全自动射击（30 发弹匣，`R` 换弹） |
| `F` / HUD 按钮 | 全屏切换 |
| `Esc` | 释放指针锁定 |

## 运动机制

规则集中在 `assets/gameplay/movement.ts`（纯函数状态机，不依赖 World）。

**重力与滞空**：重力 16.5 m/s²（原 24），起跳初速相应从 8.1 降到 6.9，所以顶点高度基本不变
（约 1.45 m，站在 0.9 m 台阶上仍够得到 1.7 m 台），但上升时间从 0.34 s 变成 0.42 s，
二段跳 6.2、墙踢上抛 7.2——整体是更"飘"的 Pilot 手感，而不是砖头下坠。

**滑铲**：地面速度 > 4.6 m/s 时按下蹲触发。入场会在当前速度上再乘 1.1（不低于 11.6 m/s），
所以滑铲是**加速**而不是只保速；之后每秒只掉约 10%（`e^-0.1t`，下限 6 m/s），1.35 s 结束，
松开蹲键超过 0.28 s 提前站起。

滑铲方向**只跟已有的速度方向走**，不接受反向输入：面朝前按 `S` 不会变成倒着滑，转向权限也只有
35%，且反向输入被直接忽略。

**滑铲接跳（slide hop）**：滑铲中按跳保留滑铲速度并再乘 1.06（上限 10.3 m/s 以上不再加成，
避免反复滑铲跳自己叠速），落地后可立刻再次进入滑铲；起跳后**二段跳仍然可用**（HUD 会显示
`1 JUMP` → `2 JUMPS`）。实测 8.6 → 滑铲 11.5 → 1 s 后 10.4。

**蹬墙跑**：离地、水平速度 > 3.6 m/s、侧向 0.48 m 内有**达到胸高**的竖直表面时自动吸附。
吸附时只消掉撞向墙面的法向分量（所以损失正比于入射角余弦 × 速度），再给 1.22 倍入场加速。

贴墙后的摩擦**不是**衰减到 0，而是收敛到 Titanfall 的"目标速度" 340 u/s（340 × 0.0254 ≈ 8.6 m/s，
正好等于冲刺速度）：高于它按 `e^-0.7t` 缓慢回落，低于它按 14 m/s² 加速上去。此外头 0.07 s
（约 4 帧）内墙不咬人——这就是墙踢窗口：**贴墙第 1 帧就跳，整段入场速度原封不动带走**；
贴久了再跳，摩擦已经把速度吃掉了。垂直速度不再被硬截断（跳进墙会保留上抛弧线，再落到
+1.15 / −2.4 区间），最长 2.1 s，超时脱墙给 1.12 倍脱墙加速，冷却 0.32 s。

**墙踢（wall kick）**：贴墙时按跳，沿墙面法线 7.4 m/s 弹出 + 垂直 7.2 m/s，切向速度保留 1.06 倍
并由输入方向偏折（±3.2 m/s 转向空间）。**只蹭到墙也能踢**：不需要完整蹬墙跑，触墙状态下按跳
给 6.2 / 6.6 的弱化版，同样把跳跃次数重置为 1，所以墙踢 → 二段跳可以连。

**空中**：转向只能把速度**加到** 8.6 上限，不会把滑铲/蹬墙跑带出来的超额速度拉回去——
离开墙之后速度是你挣来的，不该被空控吃掉。

**速度上限**：所有加速来源（入场加速、墙踢、滑铲跳、脱墙加速）最后统一夹在 **13 m/s**，
而且入场加速只在速度 ≤ 8.6 时生效——所以反复贴同一面墙不会一直叠速，天花板是硬约束。

**坠落重置**：角色 y < -4（掉出地图）时立刻传送回出生点，运动状态（速度、蹬墙、跳跃计数、
视角）全部清零，HUD 弹出 `FELL — REDEPLOYED`，避免带着残余下坠速度复活。

相机随之倾斜 ±0.15 rad、滑铲时视点下沉到 0.78 m、FOV 随速度张开。

场地（`assets/gameplay/level.ts` 是唯一数据源，渲染、物理碰撞、墙面探针、射击射线共用一份盒体数据）：

- 出生点前方：1.3 m 净高的滑铲横杆 → 斜坡 → 起跳平台；
- 左侧：5 m 宽、16 m 长的双向蹬墙走廊（`lane-west` / `lane-east`，末端封墙，跑完必须墙踢）；
- 右侧：一面 17 m 长的单侧长墙（`long-wall`）；
- 右侧后场：三级实心跳台（0.9 / 1.7 / 2.6 m 半高），验证二段跳；
- 一个斜放的箱子，仅用于打破直线视线。

蹬墙面的黄色条带由 `WALL_STRIPES` 从盒体数据推导，不手写坐标，改地图不会漂。
枪械视模型由 8 个盒体拼成（挂在相机下），带后坐力、冲刺收枪、枪口闪光、命中点标记。

## HUD / 音效 / 全屏

- HUD 是独立的前端插件 `assets/ui.pack.ts`（`forge.json#roots.frontend`）：在 host 的 `#game-ui`
  （uiRoot）里建 shadow root，`hud-markup.ts` 提供结构与样式。含准星、速度条、运动状态
  （跑动时显示 `· RUN`）、弹匣、操作提示、指针锁定提示、全屏按钮。
- 这里刻意**不走 UiAsset 通道**：那条路径要 `inject: ['assets']`，host 替换 assets 服务时会重载
  fiber，apply 里的异步等待会撞上 `INACTIVE_EFFECT: cannot create effect on inactive context`
  （表现为间歇性启动失败）。改成同步建 DOM、只依赖 `gameHost` 后，冷启动连测三次都干净。
- 玩法插件跑在 Engine Worker 里，碰不到 DOM，所以状态通过 host MessagePort 以 12 Hz 单向下发
  （`pilot/hud` 频道），页面侧只负责渲染；全屏是唯一页侧动作（需要真实用户手势）。
- 音效分两类（`assets/hud-audio.ts`）：
  - **换弹用真实采样**，来自 Mixkit 免费音效（Mixkit License），以 base64 内联在
    `assets/hud-sfx.ts`，不依赖二进制资产管线。三段拼接：弹匣卡笋松开（0.18 s）→ 140 ms 后
    弹匣滑出（0.54 s）→ 换弹完成时拉机柄/枪机到位（0.35 s）。
  - 其余（枪声、跳跃、二段跳、贴墙、墙踢、落地）仍是 WebAudio 现场合成。
  - 首次指针按下的手势里解锁 AudioContext；采样解码失败会退回合成音。

## 工程边界

| 路径 | 职责 |
|:--|:--|
| `forge.json` | 工程身份；`roots.engine` 指向 `assets/game.pack.ts`，`roots.frontend` 指向 `assets/ui.pack.ts`。 |
| `assets/game.pack.ts` | 引擎装配根：按 physics → world → gameplay 顺序挂载并逐个等待激活。 |
| `assets/scene-owner.pack.ts` | 场景宿主：加载并实例化白模场景，对外提供 `fpsScene`。**必须 inject `physics`**：场景实体带 `RigidBody`/`Collider`，若不等 physics 注册组件词汇表就校验场景资产，会报 `asset-package-invalid: unknown component`，并把整个启动级联拖垮（表现为 physics 抛 `INACTIVE_EFFECT` 的误导性报错）。 |
| `assets/scene.pack.ts` | 场景资产（场地、灯光、相机、玩家胶囊、枪械与命中标记实体）。 |
| `assets/materials.pack.ts` / `geometry.pack.ts` / `environment.pack.ts` | 材质、单位立方体网格、程序化阴天天空。 |
| `assets/ui.pack.ts` + `hud-markup.ts` | 前端根：HUD 建 DOM、全屏、指针锁定提示。 |
| `assets/hud-audio.ts` + `hud-sfx.ts` | 页侧音效：合成音 + 内联的换弹采样。 |
| `assets/gameplay/` | `movement.ts`（状态机）、`level.ts`（关卡数据 + 墙面探针 + 射线）、`gameplay.ts`（ECS 系统）。 |
| `assets/__tests__/` | Vitest 行为测试。 |
| `scripts/pilot-smoke.mjs` | 冒烟：帧循环、指针锁定、移动/跳跃/滑铲/射击截图。 |
| `scripts/wallrun-speed.mjs` | 沿长墙蹬墙跑并采样 HUD 速度曲线。 |
| `scripts/tuning-probe.mjs` | 手感回归：冲刺切换、滑铲入场、滞空、换弹状态。 |
| `scripts/slide-jump-probe.mjs` | 滑铲保速曲线、滑铲接跳、滑铲后二段跳（HUD 显示 `2 JUMPS`）。 |
| `scripts/slide-jump-exact.mjs` | 玩家实际按键序列（全程按住 W+Ctrl 再按空格）复现滑铲接跳。 |
| `scripts/dump-fatal.mjs` / `startup-diag.mjs` / `headed-probe.mjs` | 启动诊断：fatal 详情导出 / 全程加载状态与控制台跟踪 / 有头模式对照。 |
| `scripts/verify-sfx.mjs` | 用浏览器 AudioContext 解码内联采样，报时长，证明字节可播。 |
| `scripts/hud-probe.mjs` / `zoom-fire.mjs` | HUD 与全屏联动 / 准星区域放大。 |

## 验证状态

已验证（Edge + Playwright，`http://localhost:5173/`，143–145 FPS）：

- 帧循环稳定，无致命错误；冷启动连续三次干净
- 指针锁定可获取，鼠标视角生效；锁定后「Click to take control」提示消失
- 冲刺切换：点一次 Shift 后松开，速度稳定 8.6（状态栏 `GROUND · RUN`）；再点一次掉到 5.8（`GROUND`）
- 滑铲保速：8.6 → 入场 11.5 → 1 s 后 10.4；按住 `S` 不会掉头成倒滑
- 滑铲接跳 + 二段跳：状态 `SLIDE` → `AIR`，HUD `1 JUMP` → `2 JUMPS`
- 蹬墙跑：8.6 → 吸附 10.5 → 1.3 s 后仍 9.4，全程不低于目标速度 8.6；墙面黄条倾斜（相机侧倾）
- 换弹：射击后 `RELOADING` 出现，弹匣回满；两段采样解码成功（0.179 s / 0.352 s，48 kHz 立体声）
- 全屏按钮：`document.fullscreenElement` 由 null 变为有值

单测覆盖（`pnpm test`，33 项）：滑铲入场加速/保速/不倒退/取消/接跳/落地再接滑铲、二段跳上限与落地清零、
滞空高度与上升时间、蹬墙入场不掉速/目标速度收敛/慢速墙上加速/踢窗口保速/贴久了掉速/超时脱墙、
墙踢方向与切向保留/冷却、触墙墙踢、空中不回落超额速度、反复墙踢与滑铲跳不超过 13 m/s 上限、
低矮几何不误判为墙面、射线命中。

未验证：真实鼠标手感（灵敏度、左右连续换墙）、音效**听感**（只能证明字节可解码、播放不报错，
音量与音色合不合适需要人耳判断）、爆炸伤害（本作没有敌人和伤害来源）。

玩家碰撞由 Rapier 3D 的 `CharacterController` + `PhysicsWorld.moveAndSlide` 处理；墙面判定与射击命中
用解析盒体探针（`level.ts`），与碰撞体共享同一份数据，因此不需要额外的碰撞查询接口。

`pack-index.json`、cooked packages、DDC、`dist/` 都是构建产物，不手写。
