# Drawnix 白板 · DeepSeek Harness 插件

把 [plait-board/drawnix](https://github.com/plait-board/drawnix) 的白板编辑器接进 DeepSeek Harness（DSH）：在会话右侧栏直接打开白板，自动保存到当前工作区，同时让 Agent 通过工具读写同一块白板。

## 非官方声明与署名

本插件是 **非官方** 的 DSH 集成，不是 Drawnix 项目的一部分，也未获得其背书。它把 [plait-board/drawnix](https://github.com/plait-board/drawnix)（MIT License，Copyright (c) 2024 Drawnix）和 Plait（MIT）的代码 **原样、未修改** 地打包进 `lib/client.js`（仅做压缩），自身只包含 DSH 适配层：右侧栏标签、工作区持久化、`drawnix_board` 工具和 Markdown/Mermaid 转换的调用。

- 完整的第三方清单（包名、版本、许可证、版权行、主页）见 `THIRD-PARTY-LICENSES.md`，由 `npm run licenses` 从实际构建输入生成。
- 请勿把本插件描述为 Drawnix 官方产品；引用时请注明上游仓库。
- 本插件自己的代码同样以 MIT 发布（见 `LICENSE`）。

## 当前能力

- **原生 DSH 界面**：右侧栏标签页 + 会话标题旁的「白板」按钮，不走 iframe 壳，也不启动额外服务器。
- **完整的 Drawnix 编辑器**：思维导图、流程图、形状、箭头、自由画、文字、缩放/画布主题等 Drawnix 自带工具保留。
- **工作区持久化**：白板以 Drawnix 原生 `.drawnix` JSON 存在 `<工作区>/.dsh/drawnix/<board>.drawnix`，默认白板 id 为 `main`。
- **多白板**：标题栏下拉切换，支持新建、删除、从工作区重新载入、导入/导出 `.drawnix`。
- **防覆盖**：编辑自动保存（650 ms 防抖），带基于内容 hash 的乐观并发检查；Agent 或其他窗口改过同一块白板时会出现「载入最新 / 用本地版本覆盖」选择。
- **Agent 工具 `drawnix_board`**：
  - `list`：列出当前工作区的白板；
  - `read`：读取摘要（文字、节点类型、连线、思维导图 Markdown 大纲），`detail: "full"` 返回原始 Drawnix JSON；
  - `write`：覆盖/新建白板，`format` 支持 `markdown`（生成思维导图）、`mermaid`（流程图、时序图、类图等）和 `drawnix`（原生 JSON）；
  - `delete`：删除白板文件。
- **双向同步**：白板空闲时会每 3 秒检查一次外部变更并自动载入；编辑中不会强行覆盖本地未保存内容。

## 使用

1. 按下文「安装」一节装好并启用插件。
2. 打开任意会话，点击标题区域右侧的「白板」按钮；或打开右侧栏，在指南页点击 Drawnix 白板入口。
3. 直接使用 Drawnix 的画布和工具栏。修改会自动保存；顶部状态显示「已保存 / 保存中… / 未保存」。
4. 也可以直接对 Agent 说：「用 Drawnix 画一张项目路线图，写入 main 白板」——Agent 会调用 `drawnix_board`。

### 给 Agent 的调用示例

Markdown 思维导图（替换 `main`）：

```json
{
  "action": "write",
  "board": "roadmap",
  "name": "项目路线图",
  "format": "markdown",
  "content": "# 项目路线图\n\n## 调研\n- 用户\n- 竞品\n\n## 实现\n- 插件\n- 测试"
}
```

Mermaid 流程图：

```json
{
  "action": "write",
  "board": "flow",
  "format": "mermaid",
  "content": "flowchart TD\n A[开始] --> B{是否通过}\n B -->|是| C[结束]\n B -->|否| D[修改]"
}
```

读取后修改原生 JSON：

1. `drawnix_board({ "action": "read", "board": "main", "detail": "full" })`
2. 修改返回对象里的 `board.data.elements`，再 `drawnix_board({ "action": "write", "board": "main", "format": "drawnix", "content": "<JSON 字符串>" })`。

## 安装

在 DSH（桌面端或 `dsh web`）中安装，任选其一：

- 应用内：**插件** → **添加插件**，输入 `github:macnversion/dsh-drawnix`。
- 命令行：`dsh plugin --profile <profile> add github:macnversion/dsh-drawnix`。

装好后启用「Drawnix 白板」。npm 包发布后也可直接 `dsh plugin --profile <profile> add dsh-drawnix`。本插件声明 `engines.dsh: ^0.3.0-rc.4`，升级 DSH 后请重新验证，必要时更新此范围。

## 开发

客户端构建直接引用上游 plait-board/drawnix 的工作副本。重建 `lib/client.js` 前需要把它克隆为本仓库的兄弟目录并钉在已验证的提交上：

```sh
git clone https://github.com/plait-board/drawnix ../drawnix
git -C ../drawnix checkout b138ff867943ddff6c4c79560e10ab6ee3b5600e
```

然后：

```sh
npm install
npm run build      # esbuild 打包 Drawnix React 组件为 DSH client module
npm run licenses   # 从实际构建输入生成 THIRD-PARTY-LICENSES.md（build 会自动执行）
npm run check      # 语法检查
npm test           # 白板存储、HTTP 桥接、工具、冲突与 Markdown/Mermaid 转换测试
```

修改 `src/client/` 后需重新运行 `npm run build`；Client bundle 会被 DSH 的模块热重载或在下一次插件重新启用时载入。修改 `src/host/` 后，Host 进程在 DSH 重启（或重新启用插件）后使用新代码；重启前正在运行的 Host 仍会沿用内存中的旧模块。

源码结构：

- `src/host/board-store.js`：白板文件读写、校验、版本 hash、冲突检测、摘要；
- `src/host/convert.js`：Markdown → Drawnix 思维导图；Mermaid → Drawnix 元素（临时 JSDOM 与 SVG 测量 shim，调用后恢复全局变量）；
- `src/host/plugin.js`：注册 `drawnix_board` 工具与 `/api/dsh-drawnix`（走 DSH `connection.fetch` 鉴权栅栏）；
- `src/client/`：DSH 客户端插件（右侧栏标签、标题按钮、自动保存、冲突处理、导入导出）；
- `drawnix/`：上游 Drawnix 仓库的工作副本，客户端构建直接引用其组件和样式，未修改其核心代码。
- 客户端构建将 `@plait/*` 强制 alias 到 `drawnix/node_modules` 的同一份模块，避免 bundle 里出现两份 Plait core（其 board WeakMap 不共享）。
- 白板标签不设置 `keepMounted`：切换右侧栏标签时组件会卸载重载，避开 Drawnix 隐藏画布滚动容器造成的 viewport 偏移；未到防抖时间的修改会在卸载时立即保存。

## 边界与限制

- 白板只保存在当前工作区的本地目录，不跨设备同步，也不进入 DSH Session 日志（Session 日志只记录 Agent 工具调用）。
- Mermaid 转换在 Host 的 JSDOM 中运行，文字测量是近似值；复杂图表的布局可能与浏览器内 Drawnix 转换略有不同。
- Agent 的 `write` 会整体覆盖白板（需要保留内容时先 `read` 再合并）；UI 内的保存使用乐观并发检查。
- 当前不是上游官方插件，未修改 Drawnix 上游仓库；`drawnix/` 仅作为可替换的源码依赖。升级 Drawnix 时可重新安装其依赖、重建本插件并回归验证。
- 未做跨设备/多用户协作；依赖 DSH 自身的登录和 `/api/dsh-drawnix` 路由的 owner 鉴权。
- 右侧栏变窄时 Drawnix 的浮动工具栏会自动换到第二行，≤400px 时会缩放创建工具栏；极窄场景仍建议点击右侧栏的全屏按钮获得完整画布。

## 许可

插件代码 MIT。Drawnix 与 Plait 为 MIT；详见 `NOTICE.md` 和各依赖自己的许可。
