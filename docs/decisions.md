# 技术决策记录：引擎能力用/不用的证据

> **这里只回答“为什么这么选”，不写“做没做”。** 条目状态看 `ledger.md`。
> 规则来源：2026-11-25 用户要求「引擎自带插件能实现的，都不要自己做」。
> 方法：对照 `node_modules/@forgeax/engine/dist/facades/*.d.ts` 的 75 个能力入口逐项核对，
> 记录**用了什么**、**为什么某处仍手写**（附证据）、以及**引擎明确不覆盖**的部分。
> 只追加，不改旧结论；结论变了就在下面加一条“修正”。

## 1. 已在用引擎（不再手写）

| 能力 | 入口 | 用在哪 |
|:--|:--|:--|
| ECS / 调度 / 时间步 | `@forgeax/engine/ecs`、`/app` | `gameplay.ts` 的 Update / FixedUpdate / FixedTime |
| 输入快照 | `@forgeax/engine/input` | `INPUT_SNAPSHOT_RESOURCE_KEY`，帧首扫描系统 |
| 物理角色 | `@forgeax/engine/physics` + `physicsPlugin('rapier-3d')` | `CharacterController`、`moveAndSlide`、玩家 `Collider` |
| 数学 / 变换 | `@forgeax/engine/math`、`/scene` | `vec3`/`quat`、`Transform`、`PROPAGATE_TRANSFORMS_SYSTEM` |
| 渲染 / 材质 / 几何 / 打包 | `render`、pack 管线 | `scene.pack.ts` / `materials.pack.ts` / `geometry.pack.ts` |
| **导航网格烘焙** | `@forgeax/engine/import/navigation-bake` | `scripts/bake-nav-mesh.ts`（构建期，产出 `nav-mesh.data.ts`） |
| **导航查询 / 寻路** | `@forgeax/engine/navigation` | `createNavigationMesh` + `project` + `findPath`（funnel 已拉直） |
| **沿路径行走** | `navigationFollowSystem` + `NavigationAgent` | `FixedUpdate` 里的点跟随器推进敌人位移 |

## 2. 2026-11-25 的三处替换

### 2.1 手写 A* → 引擎 grid/graph A*

第一版把搜索交给 `createNavigationGrid` + `NavigationGraph.findPath`。

### 2.2 手写栅格化 → 烘 Recast navmesh

`nav.ts` 原来自己把关卡盒栅格化成 0.5 m 位图、膨胀 agent 半径、再自己做 string-pull。
现在全部是构建期产物：

- `scripts/bake-nav-mesh.ts` 把 `LEVEL_BOXES`（跳过 `decor`）与 `CURVED_WALLS`
  （按 `CURVE_CHORD` 切成 0.4 m 弦段）转成三角形，交给 `bakeNavigationMesh`；
- Recast 负责体素化、按 agent radius 侵蚀、凸多边形分解；产物是纯 JSON
  （160 多边形 / 252 顶点，10 KB），写进 `assets/gameplay/nav-mesh.data.ts`；
- 运行时 `createNavigationMesh` 后只用两个原语：`project`（可走性 / 最近点）与
  `findPath`（已拉直的走廊点）；
- `smoothPath`、`lineWalkable`、`buildNavGrid` 的位图与 A* 全部删除。

查询高度取 `y = 0.15`（烘焙面在 y = 0.1，共面会让距离无意义）；"可走"判定用
**XZ 偏差 ≤ 6 cm**，而不是 3D 距离，避免高度差把墙内点误判为可走；
路径端点的 `maxProjection = 0.75`，小于最薄墙厚 0.8 m —— 卡进墙里的身体被拉回**原侧**，
不会穿墙吸附。

**防"忘了重烘"**：`nav-signature.ts` 对关卡数据做 FNV-1a 指纹，烘进资产；
`nav.test.ts` 复算并与 `NAV_LEVEL_SIGNATURE` 比对，改关卡不重烘会直接红。

> 改关卡后的流程：`./node_modules/.bin/tsx scripts/bake-nav-mesh.ts` → `forgeax project build`。

### 2.3 手写 waypoint 积分 → 引擎 `navigationFollowSystem`

位移现在由引擎的点跟随器在 `FixedUpdate` 推进（契约见 navigation README：
"the point follower owns local Transform movement"）。AI 只负责：

- 每帧读 `Transform.pos` 作为身体位置（代替自己积分）；
- 决策去哪，重规划时 `setNavigationPath(root, route)` 一次性交路线 + 设 `speed`；
- 用 `NavigationAgent.status === arrived` 判断"走完了"，代替旧的 `pathIndex`；
- 之后才是挤压与墙内回退（引擎明确不做避让，见 §3）。

删掉的本地机械：`ENEMY_MAX_DT`、`ENEMY_WAYPOINT_EPS`、`pathIndex`、每帧 waypoint 循环。

**踩坑（写下来免得重犯）**：`world.set` 只能改已存在的组件，新加组件必须
`world.addComponent(entity, { component, data })` —— 用 `set` 会返回
`component-not-present`，而插件里 `unwrap()` 会让整个 gameplay 静默不启动
（HUD 停在 `FPS --`）。另外清路径必须**同时**清本地位图镜像和引擎里的路线
（`clearDummyPath`），只清一半会让尸体沿旧走廊继续走。

## 3. 仍手写，及证据

| 手写处 | 为什么引擎不做 |
|:--|:--|
| `level.ts` `raycastLevel` / `rayCurvedWall` | 关卡只存在为渲染 mesh / authored box，**没有物理体**（`Collider` 只有玩家）。`PhysicsWorld.raycast()` 打不到墙；给整关建静态碰撞体会带来浮点偏差与 KCC 冲突，且弹孔精度依赖解析求交。 |
| `combat.ts` `raycastEnemy`（胶囊命中盒） | 敌人刻意无物理体（否则被角色控制器推着走）。命中盒是解析胶囊，`bodyScale` 同步。 |
| 重叠分离（12 行，`ENEMY_MAX_STEP` 截断） | `solveNavigationAvoidance` 是**速度障碍**，不分离已重叠的身体。实测（间距 0.15 m、双方半径 0.4）输出仍是原速直行 `{x:3.4,z:0}`，无任何推开量。引擎 README 也写明 follower "not collision or avoidance"。 |
| `perceive.ts` 视锥 / `acquireTime` / `visibilityScore` | 引擎没有感知系统（`engine-npc` 只是把外部 NPC soul 适配进 ECS，需 `@forgeax/npc-client` 服务）。 |
| `facing.ts` 转向速率模型 | 同上，感知→朝向的策略层。 |
| HUD DOM（`hud-markup.ts`） | HUD 在 presentation realm，12 Hz `HudMessage` + 隐藏镜像供探针断言；`engine/ui` 是 blitz 渲染面，不接管 DOM 呈现层。 |
| 敌人四态状态机 | `@forgeax/engine/state` 是 **world 级单状态机**：`setNextState(world, token, variant)` 把"当前状态"存在按 token 命名的 Resource 里，没有实体维度（`stateResourceKey(token)`），转移还是"下一帧生效"。四个敌人各自四态需要四个 token 硬编码，与"一套 AI 数据驱动"冲突。等价能力只能自己写——现在就是几十行 `switch`。 |

## 4. 结论

- 寻路与行走：**零本地算法**，只剩"关卡数据 → 三角形"的适配层与 20 行贴墙修正。
- 唯一还像"轮子"的是 12 行重叠分离，且引擎确实不做这件事（有实测）。
- 音频（`engine-audio`）是 asset-driven（Clip + Loader + MusicScore + AcousticRegion），
  当前白盒是手写 WebAudio 合成、无素材；要做 3D 音乐/音效得先有音频资源，属功能待办。

## 5. 骨骼动画的推进位置（2026-12-06）

- **决定**：在 `pilot-range-camera` 系统里每帧调用 `advanceAnimationPlayer(world, dt)`，
  不使用 `registerAdvanceAnimationPlayer(world)`。
- **为什么不用注册式**：注册在 `apply()` 的异步块里发生（要等 `host.assets.load` 解析完），
  此时 `addSystems` 返回成功但系统不进执行列表——见 `docs/feedback.md` 同日条目。
- **顺序要求**：`pilot-range-camera` 声明 `before: [PROPAGATE_TRANSFORMS_SYSTEM]`，
  它写出的关节 `Transform` 就是同一帧蒙皮要读的值；换系统就必须重新核对这个顺序。
- **重开条件**：若引擎修复晚期 `addSystems`，或推进改到 `FixedUpdate`，
  改回注册式之前必须先做关节双采样验证（相隔 600 ms 读同一关节，值必须变化）。
  静态姿态与"动画没跑"在截图里不可区分，只有采样能区分。

