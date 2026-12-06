# 需求台账

> **唯一的状态真源。** 别的文档不许写状态，只许引用这里的 ID。
> 维护规则见 `README.md`；验收线见 `goal.md`。最后更新：2026-11-25（基线实测）

## 统计

| 状态 | 条数 | 含义 |
|:--|--:|:--|
| 已完成 | 27 | 有可复跑的证据（探针 / 单测 / 命令输出） |
| 待验证 | 4 | 代码写了，但**没有任何实测证据** —— 不算完成 |
| 待做 | 28 | 没做 |
| 已放弃 | 5 | 明确不做，理由已写，不再排期 |
| **合计** | **64** | |

基线（2026-11-26 01:50 实测）：`tsc --noEmit` **0 错**、`vitest` **17 文件 / 264 条全绿**、
`forgeax project build` 通过、`wave-probe` **21/21**。

## 阶段路线

路线来自 `review/2026-11-25-engine.md` §7，这里只做 ID 映射。**顺序不能改**，
因为后一步的形状由前一步决定（尤其 G-04 决定所有上层代码形态）。

| 阶段 | 目标 | 含条目 | 状态 |
|:--|:--|:--|:--|
| 0 还债 | 装配缺陷清理 | G-01 G-02 | 1 完成 / 1 待验证 |
| 0′ 免费观感 | bloom + 已烘贴图 | V-01 V-02 | bloom 已完成 / 贴图待验证 |
| 1 局的地基 | 状态归属 | G-03 | 待做 |
| 2 敌人可生成 | prefab + 池 | G-04 | 待做 |
| 3 一局闭环 | 波次 / 胜负 / 结算 | G-05 P-01…P-09 | 待做 |
| 4 别人能玩到 | package + 托管 | R-01 R-02 | 待做 |
| 5 观感第二笔 | VFX / 贴花 / 声音 | V-03…V-06 | 待做 |
| 6 AI 打磨 | 掩体 / 搜索 / 投掷物 | A-10…A-13 | 待做 |

---

## G · 地基 / 装配 / 性能

| ID | 需求 | 状态 | 证据 / 下一步 | 依赖 |
|:--|:--|:--|:--|:--|
| G-01 | 导航跟随系统注册移入 `ctx.effect` 并给 `removeSystem` | 待验证 | 代码已改、`build` 通过；**轴重载未实测**，无法证明不撞 `navigation/follow-path` | — |
| G-02 | `addComponent` 前先查 `has`，避免结构性变更撞热路径 | 已完成 | build 后 `ammo-color-probe` 6/6、`enemy-move-probe` 通过 → 证明 gameplay 插件正常启动 | — |
| G-03 | **局的归属**：`RoundPhase` 用 engine-state，`hp / kills / graceTimer` 从闭包提升为 Resource | 待做 | 现在三者在闭包各写各的，`redeploy()` 只补血；不先做，波次必与闭包抢所有权 | — |
| G-04 | **敌人可生成**：Dummy 组件化 + 每 archetype 一份 prefab + `Disabled` 池化 + 生成/回收契约 | 待做 | 场景骨架是构建期按 key 写死 4 组，运行期无模板可复制 → 数量锁死 4 | G-03 |
| G-05 | 波次调度做成**独立 pack 插件**，不塞进 2900 行的 `fpsPilot` | 待做 | `dummies` 是闭包局部量，外部插件查不到；必须先有 G-04 | G-04 |
| G-06 | `repathTimer` 初值加随机抖动 | 待做 | 现全为 0，20 个敌人会同帧齐发 `findPath` | — |
| G-07 | 每帧分配收敛 + 去掉无条件写 root Transform | 待做 | 每帧 60~80 个小对象（`{t,p}`、`pilotSamples`、`quat.eulerY`…） | G-04 |
| G-08 | 接引擎 profiler，`package.json` 的 `forgeax.metrics` 全关 | 待做 | 定量优化前必须先有数字，手写探针只能定性 | — |
| G-09 | 关卡数据化（`level.ts` 现在是硬编码盒子） | 待做 | 与 A-16 一起做才有意义：关卡要改之前先要能改 | A-16 |
| G-11 | MCP 服务版本错配：`~/.forgeax/game-mcp` 是 `@forgeax/game@0.4.2`（期望 0.4.8），对 0.5.0 工程报 `engine_release_mismatch`，导致 `forgeax_run_current_game` 不可用 | 待做 | 0.5 的 MCP 由 `@forgeax/marker` 提供；`marker update/install --ide` 在 Windows 全部死在 `spawn npx ENOENT`。修法：全局装 marker 后把 `~/.workbuddy/mcp.json` 指向它的 `dist/main.js` | — |
| G-10 | **引擎 0.4.8 → 0.5.0 升级** | 已完成 | 代码 5 处适配：`load()`+`release()` 取代 `loadByGuid`+`allocSharedRef`、4 个 pack 加 `plugins: true`、physics 入口改 `physics-rapier3d`、`bloomSoftKnee`→`bloomSmoothWidth` / `bloomScatter`→`bloomRadius`、pnpm 12.23（要求 ≥12.15）。验证：tsc 0、vitest 256/256、build OK、9 个探针中 8 绿、HUD 67 个 data-part 挂上。**副作用：0.5.0 整体亮度约 3.7×（墙面 sRGB 88→160），已用 exposure 0.92→0.5 压回 122** | — |

## P · 一局闭环

| ID | 需求 | 状态 | 证据 / 下一步 | 依赖 |
|:--|:--|:--|:--|:--|
| P-01 | 模式开关 `sandbox` / `run`（默认 sandbox，GM 可切） | | 已完成 | F2 切换 sandbox / run；sandbox 仍只放 4 个（2 assault / 1 marksman / 1 heavy）。证据：`scripts/wave-probe.mjs` 5/5 | — |
| P-02 | 抽出 `spawnDummy(spawn, index)` | | 已完成 | `applyRound` 统一负责「谁在场」，复用 `respawnDummy` 起用、scale 0 隐藏，未新增生成路径 | G-04 |
| P-03 | `combat.ts` 加 `WAVES` 表（数量 / 兵种组合 / 进场点） | | 已完成 | `round.ts` 的 `WAVE_COUNTS = [4,5,6]`；`ENEMY_SPAWNS` 扩到 8 个点位供三波取用。兵种目前由点位顺序决定，未做逐波加权 | G-04 |
| P-04 | 波次调度：全灭后约 3 s 进下一波 | | 已完成 | `gap` 阶段 3 s（`WAVE_GAP_SECONDS`），由 AI tick 内的 `tickGap` 推进；单测覆盖 gap→wave 与最后一波不进 gap | P-03 |
| P-05 | 关掉 5 s 自动复活（按 `mode` 分流） | | 已完成 | run 模式下 `killDummy` 把 `respawnTimer` 置 0，自动复活只在 sandbox 生效 | P-01 |
| P-06 | 胜负判定：最后一波清空→胜利；`hp<=0`→失败 | | 已完成 | `onWaveCleared` / `onPlayerDown` 判定，横幅报 VICTORY / DEFEAT；失败不再原地 redeploy。结算面板见 P-07 | P-04 G-03 |
| P-07 | 结算叠层 + 重试（复用 `showPanel` 骨架） | | 已完成 | `[data-part=result]` 全屏卡片（VICTORY/DEFEAT + 击杀/波次 + RETRY）；RETRY 走 GM 通道 `action: 'retry'` → `resetSession()` + `applyRound(startRound())`，血量/击杀/敌人/枪械/超能全部归零。`resetSession()` 由暂停菜单 `restart` 与 `retry` 共用，避免两份重置逻辑漂移。证据：`wave-probe` victoryCard / defeatCard / retryClearsCard / retryWave1Fresh | P-06 |
| P-08 | HUD 波次 `x/3` + 剩余敌人计数 | | 已完成 | 顶部常驻条 `.wave`（`data-part=wave`），文案由 `round.ts` 的 `waveLabel()` 产生：`WAVE 2/3 · 5 LEFT` / `WAVE 1/3 CLEARED · NEXT 3s`，靶场与结算时隐藏。证据：`wave-probe` runWave1Strip / gapCountdown / wave2Strip / wave3Strip | P-04 |
| P-09 | `scripts/wave-probe.mjs` | | 已完成 | **21/21**。新增断言：清场→3 s 空档倒计时→第 2 波 5 个→第 3 波 6 个→胜利卡；F4 致死→失败卡 hp 0；点 RETRY→回第 1 波 4 个 / 满血 / 卡片消失。驱动用 F3（清波）/F4（致死）两个规则调试键，不靠瞄准 | P-07 |

## L · 关卡设计（2026-11-26 新增，用户指出“关卡根本没有设计，滑墙没用上立体空间”）

| ID | 需求 | 状态 | 证据 / 下一步 | 依赖 |
|:--|:--|:--|:--|:--|
| L-01 | 关卡立体化 + PvE 节拍分区 | ✅ 已完成 | **30 × 56 m，五个节拍**（滑铲管按你要求去掉）：亮相/安全区（Z 20..28，1.2 m 闸门 + 补给箱）→ 竞技场 A（Z 4..20，两座 4 m 塔 + 台阶 + 3 m 箱）→ 壕沟跨越（Z −1..1，2 m 深，中间 8 m 桥，两侧只有墙跑/跳）→ 竞技场 B（Z −20..−4，中央 4 m 高台**只给玩家**、东连廊 +2.5 有台阶、两根 3 m 柱 + 弧墙）→ 终局（Z −28..−20，+1 m 台地 + 12 m 核心塔地标）。渲染/碰撞/命中/导航全部由 `LEVEL_BOXES` 派生 | — |
| L-02 | 导航多层连通：敌人能上塔、上连廊、进终局 | ✅ 已完成 | **台阶不是坡道**：坡道方案在 Recast 里两次失败（见证据列），改成 0.3 m 踏步的实体台阶。bake 用四元数世界矩阵（`scripts/bake-nav-mesh.ts` 的 `TQ`），navmesh 160 → **271 凸多边形**。`nav.ts` 的 `NavPoint` 补上 y，`isWalkable/nearestWalkable/findPath` 全部按真实高度查询，AI 回读 Transform 的 y —— 否则走上台阶也不涨高度。证据：`nav.test.ts` 20 条全绿，含「爬塔到达 +4」「连廊 +2.5 可达」「终局 +1 可达」「每层各自可站立且不串层」 | L-01 |
| L-03 | 出生点按节拍分段 + 逐波加权 | ✅ 已完成 | 15 个点位分三段（0..3 竞技场 A / 4..8 竞技场 B / 9..14 终局），`waveSpawnStart()` 按波取段，不再"从头取前 N 个"。W1 = 塔上 2 + 地面 2，W2 = 连廊/高台/地面，W3 = 台阶上 3 + 塔下重甲。证据：`wave-probe` 21/21，wave2/3 兵种构成与设计一致 | L-02 |
| F-10 | 平视打不中远处敌人（准星压在敌人身上、弹药在减、血量不动） | ✅ 已完成 | **根因：玩家眼高 1.65 m，敌人命中盒顶只有 1.60 m** —— 平视射线从敌人头皮上方掠过，距离越远越明显（准星在水平线上、敌人小，玩家不会下压）。实测证据：15 m 处平视开火 `t-1 d31.5`（子弹飞 31.5 m 打在墙上），下压 0.34 度立刻 `t2 d15.0` 并掉血。修法：命中盒抬到 1.83 m（body 0..1.50、head 1.47..1.83），视觉保持 1.6 m —— 判定比模型宽松 20 cm，符合 FPS 惯例。顺带修 `resolveShot` 没把 `bodyScale` 传给 `raycastEnemy`（重甲 1.1 倍的头盒比 HUD 认定的窄 10%，出现「准星锁着人却打不掉血」） | — |
| F-11 | 移动状态与射击精度/后坐解耦（墙跑、滑铲、冲刺对枪口没有影响） | ✅ 已完成 | 开局时 `fire()` 的 cone 只有 `recoil.bloom`，**站桩和以 8.6 m/s 墙跑扫射一样准**，机动纯粹是风险没有收益。现按状态调制：墙跑/滑铲 cone **×0.3**、后坐 **×0.55**（枪被压住）；空中 ×1.1；地面冲刺 ×1.35；走/站 ×1.0。HUD 准星 gap 和实际判定共用同一个乘子，不会再出现「显示一套、判定一套」。实测：站桩连射 spread 0.60° → 冲刺 0.81°（×1.35），准星 gap 5.1 → 6.8 px | — |
| F-12 | 玩家角色模型（第一人称身体 + 影子） | 部分完成 | 资产：三维 Vanguard 士兵（three.js 示例模型，CC-BY），7325 顶点 / 11186 面，Z-up 厘米制。新增 `scripts/import-glb-mesh.mjs`（glTF→interleaved mesh.ts，按高度裁三角形）与 `scripts/jpeg-to-tex.mjs`（JPEG→rgba8 base64，headless 浏览器解码，这台机器没有 PIL）。贴图 512×512 已接进 `material/vanguard-body`。**结论：全身模型在第一人称不可用** —— 相机在 1.65 m 正好在模型头部内部，低头看到的是自己胸腔内壁；后移 18 cm 不挡视线但也就看不见了。要真正看到自己需要 viewmodel（只做手臂）或第三人称相机。**2026-12-06 已落地业界双模型拆分的前一半**：运行时给 `pilot-body` 挂 `Visibility: hidden`，第一人称画面干净（`scripts/verify-fp-body.mjs` 实测 idle / 低头 / 走动三帧无穿模）。两个坑：① scene pack **不接受** `Visibility` 组件 token（`import-internal-error: fix the generated Asset payload`），必须运行时 `world.addComponent`；② enum 只收数字，传 `'hidden'` 报 `component-field-invalid-value`，要用 `VisibilityStateValue.hidden`（=1）。**副作用：影子一起没了** —— `authorVisible === false` 让实体进不了 shadow caster 列表（`chunk-2P5VQUEP.mjs:29564`、`:46193`），`ShadowParticipation.cast` 也救不回来。`CapsuleShadow` 只对带 skeleton 的 skinned mesh 有效，静态 mesh 用不上。下一步：① 裁双臂做 viewmodel（复用 `import-glb-mesh.mjs`，但 bind pose 是 T-pose，手臂会僵）；② 第三人称相机（切回 `visible`，影子自动回来）；③ 走引擎原生 glTF skin 管线（`SkeletonPod`/`SkinPod`/`AnimationClipPod` 引擎都支持，是我们手搓 mesh.ts 绕开了它才丢的骨骼）。**2026-12-06 后半程已按路线 ③ 落地并实测**：`forgeax asset import` 把 `pilot.glb` 烘成 skeleton（49 骨）+ skin + Idle/Walk/Run/TPose 四段 clip；`worldInstantiateScene` 把整棵 glTF 树挂到玩家胶囊下；`resolveSkinJoints` 手建 name→entity 表后补 `Skin.joints`（资产层只存 `jointPaths`，实例化不会自动建映射）；`bindAnimationTargets` 按 glTF 节点路径绑定；动画由相机系统每帧 `advanceAnimationPlayer` 推进（理由见 `decisions.md` §5）。按 V 切第三人称：全身入画、地面有影子、走/跑换步态且步频随速、模型朝移动方向转身、空中降回 Idle。第一人称仍只有枪（无手臂）；`pilot-body` 静态网格保留作加载失败兜底。下一步：viewmodel 手臂——现有四段 clip 没有瞄准姿势，硬套会僵，唯一像样的做法是 IK 把双手拉到枪的握把位置 | — |
| L-02 | 导航多层连通：坡道/台阶进 navmesh，敌人能上二层 | 待做 | 引擎侧已确认可行（`NavigationBakeSettings.maxStep=0.35` / `maxSlopeDeg`）。**缺口在烘焙脚本**：`scripts/bake-nav-mesh.ts` 的 `placedBox` 只支持 yaw，坡道要带 pitch。改法：按四元数生成 world 矩阵 | L-01 |
| L-03 | 出生点按立体布局重排 + 逐波加权（近点先出，远点/二层后出） | 待做 | `ENEMY_SPAWNS` 8 个点全在 y=0；P-03 目前只加数量不加难度 | L-02 |

## A · 敌人 AI

| ID | 需求 | 状态 | 证据 / 下一步 | 依赖 |
|:--|:--|:--|:--|:--|
| A-01 | 四态状态机 idle / alert / engage / search | 已完成 | `enemy-ai-probe.mjs` 4/4 | — |
| A-02 | 视觉感知：距离 45 m → 视锥 ±60°/±35° → 3 点遮挡，发现时间随暴露度衰减 | 已完成 | `perceive.test.ts` + `enemy-los.test.ts` + `enemy-perception-probe.mjs` | — |
| A-03 | 听觉五通道：枪声 30 m / 爆炸 40 m / 重落地 14 m / 脚步节拍 | 已完成 | `enemy-squad-probe.mjs` 11/11（含脚步唤醒背后敌人） | — |
| A-04 | 受击感知：非致命伤害→知道来向（±14°）→立即 alert | 待验证 | 证据失效：`enemy-hit-probe` 在 0.5.0 下 flaky（三次跑出 3 种结果，`walkedBehindTarget`/`roundLanded` 时红时绿）。**但功能本身可用**：`combat-probe` 躯干 20 / 头 30 / 击杀 true；需把该探针重写为确定性断言（见 A-18） | — |

| A-05 | 友军情报共享：进 engage 时广播，15 m 内同伴带 ±9° 散差进 alert | 已完成 | `enemy-squad-probe.mjs`（盲眼同伴被叫醒） | — |
| A-06 | 三种兵种 assault / marksman / heavy | 已完成 | `enemy-squad-probe.mjs`（兵种构成 + 重甲血量） | — |
| A-07 | 朝向拴在视线上（看不见只能慢转）→ 绕后成立 | 已完成 | `enemy-back-probe.mjs` 6/6、`facing.test.ts` | — |
| A-08 | 没视野不开枪、躲墙后真安全 | 已完成 | `enemy-cover-probe.mjs` 5/5 | — |
| A-09 | 引擎 navmesh + `navigationFollowSystem` 位移（无自写寻路） | 已完成 | `nav.test.ts` 19 条（含关卡指纹）；`enemy-move-probe` teleports 0 | — |
| A-10 | 掩体利用 / 被打时横闪 | 待做 | navmesh `project` 已就位：身边 3~5 m 取候选点，按“玩家眼位是否可见”打分取最低 | A-09 |
| A-11 | 搜索扇区（不再走到最后已知点站着等） | 待做 | `search` 改 2~3 个扫点，lastSeen ±60°，每点停 1 s | A-01 |
| A-12 | 敌人投掷物 | 待做 | 复用 `fragPool`；触发：玩家躲掩体 > 3 s | A-10 |
| A-13 | 撤退 / 呼叫增援（血量阈值） | 待做 | 现在 <25% 仍继续对枪 | A-10 |
| A-14 | 队伍战术层：压制 + 侧翼分工 | 待做 | 成本高，需先有 A-10 与更细调度 | A-10 A-13 |
| A-15 | 垂直空间 / 多层导航 | 已放弃 | navmesh 单层 `QUERY_Y=0.15`，改动等于重做关卡与烘焙；当前关卡用不上 | 重开条件：有多层关卡设计 |
| A-16 | 关卡设计：掩体切换与战斗—喘息节奏 | 待做 | 现在是单走廊 + 半圆墙，吃不满移动系统 | — |
| A-17 | 精英兵种（第 4 种：护盾 / 召唤 / 重武器） | 待做 | 等 P-03 能按波配兵后，一行数据 + 一个技能即可 | P-03 |
| A-18 | 位置相关探针重写为确定性断言（`enemy-hit` / `squad` / `cover` / `back`） | 待做 | 2026-11-26 实测：这四支在 0.5.0 构建上全红，失败点集中在**位置假设**——`cover` 的 `squadShootsInTheOpen`、`back` 的 `walkedBehindTarget`、`squad` 的 `cWoke` 都要靠"按住 WASD N 毫秒走到某点"，而 `enemy-ai-probe`（不依赖走位）同一次跑是绿的，说明 AI 本身没坏。修法：加 `action: 'teleport'`（GM 通道，带 yaw）后把四支改成「瞬移到位→读 HUD→断言」。另：四支原本硬睡 7 s 等加载，冷启动时会点空，已改成等 `#forgeax-fps` 出数字（AI/move 两支同日已因此转绿） | — |
| A-19 | 死亡后尸体沿未走完的路点继续滑行 | 已完成 | 根因：引擎跟随器只跳过 `status !== following` 的实体，`killDummy` 从不清路点，于是尸体带走路点滑行。修法：倒下时 `clearDummyPath`（= `setNavigationPath(root, [])`，置 idle）。证据：`assets/__tests__/nav-agent.test.ts` **3/3**（清路后 60 步零位移；对照组 1 s 走满 2 m/s） | — |

## F · 手感与射击

| ID | 需求 | 状态 | 证据 / 下一步 | 依赖 |
|:--|:--|:--|:--|:--|
| F-01 | 命中停顿（hitstop） | 待做 | 成本最低、体感最直接 | — |
| F-02 | 受击方向提示 | 待做 | 被打不知道来自哪 | — |
| F-03 | 枪械层次：ADS / 枪口烟 / 霰弹多弹丸 | 待做 | 可复用 `bloomOffset` | — |
| F-04 | 检查点与快速重试 | 待做 | 现在只有 redeploy 回出生点；与 P-07 合并考虑 | P-07 |
| F-05 | 切枪：1 / 2 数字键 + **滚轮双向环绕** | 已完成 | `weapon-wheel-probe.mjs` 6/6、`weapon-swap-probe.mjs` 14 项 | — |
| F-06 | 弹量低量按**弹匣比例**判红（≥25% 不红） | 已完成 | `ammo-color-probe.mjs` 6/6（CAR 8/30 才红，Wingman 6/6 白、1/6 红） | — |
| F-07 | 移动：墙跑 / 滑铲 / 双跳 / 动量链 | 已完成 | `pilot-movement.test.ts` + `wallrun-*` / `slide-jump-*` 系列探针 | — |
| F-08 | 玩家与 AI 共用一套 `WeaponSpec` + `resolveShot` | 已完成 | `weapons.test.ts` / `shoot.test.ts` / `combat.test.ts` | — |
| F-09 | 手雷：2 颗、可同时在空、8 s 回补、自伤 | 已完成 | `frag-self-probe.mjs`、`charges-probe.mjs` | — |
| F-10 | 武器解锁与模组（技能树已有点数骨架） | 已放弃 | 一局闭环都没有，解锁什么 | 重开条件：`goal.md` A 组全绿 |

## V · 观感

| ID | 需求 | 状态 | 证据 / 下一步 | 依赖 |
|:--|:--|:--|:--|:--|
| V-01 | 相机 bloom（threshold **0.55** / intensity 0.7 / scatter 0.7） | 已完成 | 2026-11-25 像素剖面实测：亮带核心 lum 220，衰减从改前的 3 行（抗锯齿）变成 >15 行渐进（188→145→110→106→103→101→100→98→97→96→95→94→93），墙面基线 88→93。**关键坑：阈值是场景线性 Rec.709 亮度，原值 1.05 高于 emissive 实测 0.71（0.9×1.6），管线开着但永不触发** | — |
| V-02 | `material/muzzle`、`material/impact` 绑上已烘的贴图 | 待验证 | 贴图早已烘进 pack 却从未被采样；代码已绑定，但**开火帧（~50 ms）没截到**，尚无目视证据 | — |
| V-03 | VFX effect 资产（当前 host 已挂、零 effect） | 待做 | 全场最大一处“白拿” | — |
| V-04 | 弹孔：贴花或池化 quad（不能用粒子） | 待做 | 粒子会死；`ProjectedDecal` 需 deferred | — |
| V-05 | 雾 / 大气层次 | 待做 | 白盒场景缺少纵深 | — |
| V-06 | 音频迁到引擎 `AudioSource`（现在手写 WebAudio） | 待做 | 最小路径：构建期把合成烘成 WAV → `AudioClipAsset` → `AudioSource{spatialBlend:1}` | — |
| V-07 | HUD：TTF2 横排 + 小地图 + GM 面板 + 设置 + 技能树 + 暂停叠层 | 已完成 | `hud-probe.mjs`、`player-panels-probe.mjs` | — |
| V-08 | 建筑交界处的白线在闪 | 待做 | **重新打开（2026-11-26）**：10 cm + TAA 方案实测仍在闪，已按要求回退成现在的 **4 cm + MSAA**（`EDGE_T = 0.04`、`antialias: ANTIALIAS_MSAA`），`material/edge` 保留受光 standard。所以「加粗 + 换 AA」这条路线已被证明无效，别再试第三遍。下一步换个方向查：① 描边条几何本身是不是多余（网格贴图已烘了 1 m 缝线，`materials.pack.ts` 里有注释），直接删几何只留贴图；② 条带与墙面共面导致的深度抖动；③ 用 `zfight-probe.mjs` 定量对比这三种改法 | — |
| V-09 | 画面发灰、对比不足 | 待验证 | 已调光：sun 2.2→**3.0**、Skylight 0.95→**0.34**、exposure 0.5→**0.55**。实测亮度分布 p1 17→**7**、mean 91→**78**，但 p5–p95 仍窄（31–109），灰盒本身缺明暗层次。**需要你玩一局确认是否还觉得灰** | — |

## R · 发布与验收

| ID | 需求 | 状态 | 证据 / 下一步 | 依赖 |
|:--|:--|:--|:--|:--|
| R-01 | `build --base` + `package --format web-zip`（当前 base 是 `/`，挂子路径打不开） | 待做 | 从未跑过 `package` | P-07 |
| R-02 | HTTPS 托管拿真实链接，非本机玩完一局 | 待做 | 引擎无 deploy 命令，需外部托管 | R-01 |
| R-03 | 微信小游戏 | 已放弃 | 主包 ≤4 MiB、**无 Worker**，会推翻现有 gameplay 架构 | 重开条件：浏览器版稳定后 |
| R-04 | 300 帧 gate + `capture --require-ui` 接线 | 待做 | AGENTS.md 要求但从未接 | R-01 |
| R-05 | 存档（进度 / 解锁 / 设置） | 已放弃 | 现在只有 localStorage 的玩家配置；一局闭环之前无意义 | 重开条件：A 组全绿 |
| R-06 | 手柄 / 按键重绑 / 无障碍 | 已放弃 | 不影响“能不能玩完” | 重开条件：B 组全绿 |

---

## 变更记录

| 日期 | 改动 |
|:--|:--|
| 2026-11-25 | 首次建立。从 `pve-gaps.md` / 评审文档 / 实测基线迁移 **58 条**；V-01、V-02、G-01 从“已完成”降为“待验证”（无实测证据）；存档 / 解锁 / 手柄 / 多层导航 / 微信标记为已放弃并写明重开条件 |
| 2026-12-06 | F-12 落地双模型拆分第一半：`Visibility: hidden` 运行时挂到 `pilot-body`，第一人称穿模问题消失，影子随之消失（引擎行为，与 `ShadowParticipation` 无关） |
| 2026-12-06 | F-12 走通引擎原生 glTF skin：49 骨 + 四段 clip + 第三人称取景（出生点前移 1.5 m、相机眼高 −0.45）；关节双采样 ANIMATING，无头截图 160 FPS 无报错 |
| 2026-12-06 | `skills/`（SDK 安装的能力文档，250 文件 / 3.5 MB）移出版本库：仓库是 public，跟踪等于转载第三方 SDK 文本；本地文件保留，跟踪数 441 → 191 |
