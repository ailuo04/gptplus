# gpt++ 技术契约 (v1)

> 本文件是各模块并行开发的**唯一接口契约**。任何模块的公开签名以此为准；
> 需要变更时先改本文件，再改代码。

## 1. 目标

Windows 桌面 App（Electron），用途：

1. 在 App 里管理「自定义模型提供商」：名称、BaseURL、API Key、模型列表。
2. App 提供本地网关（gateway），把 ChatGPT 桌面客户端的请求路由到用户添加的提供商。
3. App 把配置写入 Codex 配置目录，使 **ChatGPT 桌面客户端的模型选择器**里出现自定义模型。

## 2. 已验证的桌面端机制（证据）

> 补充结论来自 `research/desktop-model-picker.md`（用真实引擎驱动 `model/list` JSON-RPC 得出）
> 与 `research/codex-gateway-protocol.md`（用真实引擎 + 本地网关抓包得出）。

目标客户端：MSIX `OpenAI.Codex` 26.930.2377.0，显示名 **ChatGPT**，
可执行文件 `C:\Program Files\WindowsApps\OpenAI.Codex_26.930.2377.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe`，
内置 `resources\codex.exe`（`codex-cli 0.159.0-alpha.12.1`）。

### 2.1 四条硬约束（踩中任意一条都会静默失效）

1. **`model_catalog_json` 必须是顶层键，且写在第一个 `[table]` 之前。**
   写在文件末尾会被解析成 `windows.model_catalog_json`，引擎只打一行
   `` `windows.model_catalog_json` is ignored `` 然后什么都不做。
2. **目录是整体替换，不是追加。** 一旦生效，内置 GPT 模型从选择器里全部消失。
3. **一个坏条目会废掉整份目录。** 引擎 stderr 报一行错，然后回退到内置列表。
   空 `models` 数组同样回退（"must contain at least one model"）。
4. **改完必须重启客户端。** 选择器的 react-query key 里只有目录**路径**没有内容，
   默认缓存 5 分钟；重启是最省事的做法。

### 2.2 模型选择器的数据来源（代码路径）

```
app-initial.js @4019868  j5r → queryFn: sendRequest('model/list', {includeHidden:true, ...})
app-initial.js @4015763  l5r → 客户端过滤：hasConfiguredModelCatalog && !hidden 才算可见
app-shared.js  @2827171  W9t → model_catalog_json 是非空字符串
app-shared.js  @2827271  G9t → model_provider 指向存在的 [model_providers.<id>]
```

- `visibility: "list"` → `hidden=false`（可见）；`"hide"|"none"` → 不可见。
- `supported_in_api: false` → 该条目**从 model/list 直接消失**（不是隐藏）。
- `codex-auto-review` 被客户端硬编码排除。

### 2.3 目录条目的必填字段

`schema 校验是"逐字段报缺"的，可以用 `codex debug models` 迭代发现：

```
slug, display_name, supported_reasoning_levels, shell_type, visibility, supported_in_api,
priority, support_verbosity, truncation_policy, experimental_supported_tools
```

外加 `base_instructions` 或 `model_messages.instructions_template` **二选一必填**。
枚举取值：`shell_type ∈ default|local|shell_command|unified_exec|disabled`；
`visibility ∈ list|hide|none`；`truncation_policy.mode ∈ bytes|tokens`；
`effort` 是自由字符串。其余 39 个字段可选，多余的键会被忽略。

### 2.4 网关（wire_api = "responses"）实测契约

- 客户端只访问两条路由：`POST {base_url}/responses`（唯一热路径，`accept: text/event-stream`）
  与 `GET {base_url}/models`（仅 `codex doctor` 探活用，且**不带** Authorization）。
  没有 `/responses/{id}` 或 cancel 路由；取消 = 客户端断开连接。
- 请求恒为 `store:false`、`stream:true`、`include:["reasoning.encrypted_content"]`，
  且**从不发 `previous_response_id`**（每轮重发完整 transcript），网关可以完全无状态。
- 最小可用流是**两帧**：`response.output_item.done`（带完整文本的 message item）
  + `response.completed`（带 `usage.total_tokens`）。
- **最阴的坑：`response.output_text.delta` 只是装饰。**
  只发 delta、末尾 item 的 `content` 为空数组时，客户端 exit 0、token 计数正常、
  但**答案是空的**。文本必须落在 `item.content[].text` 里。
- SSE 的 `event:` 行可选；JSON 里的 `type` 字段必填且以它为准。
- 认证：`env_key` / `experimental_bearer_token` 会生成 `Authorization: Bearer <值>`；
  `auth.command` 可按需取得 bearer token。gpt++ 使用 `auth.command` 从本机配置读取
  网关令牌，不把令牌写入 Codex 配置，也不与 `requires_openai_auth`、`env_key` 或
  `experimental_bearer_token` 混用。
- 模型名：客户端把 body 的 `model` 原样发来，网关可任意改写（客户端不校验回显值）。
- 工具调用：网关发 `function_call`（arguments 是 JSON 字符串）或 `custom_tool_call`
  （input 是原始字符串）；客户端以 `function_call_output` / `custom_tool_call_output`
  按 `call_id` 回灌，实测往返成功。
- 重试放大：上游 500 会让客户端重试到 30 次请求 / 24.7 秒；4xx 只重试 6 次。
  **应用层错误应该返回 4xx，不要返回 5xx。**

### 2.5 `~/.gptplus` 与 `~/.codex` 的关系

- `~/.gptplus/config.json` 是 App 的唯一数据源（提供商、密钥、网关、注入开关）。
- `~/.codex/config.toml` 只被增量修改：顶层 `model` / `model_provider` /
  `model_catalog_json`，加一个带标记注释的 `[model_providers.gptplus]` 段及其
  `[model_providers.gptplus.auth]` 子段。认证命令从 `~/.gptplus/config.json` 读取当前
  网关令牌并仅通过标准输出交给 Codex；令牌本身不写入 Codex 配置。
  关闭注入时逐字节还原（原始值记录在 `~/.gptplus/backups/inject-state-*.json`）。
- 写入前备份到 `~/.gptplus/backups/config.toml.<时间戳>`，保留最近 10 份。

## 3. 目录布局

```
C:\ailuo_own\gpt++\
  package.json
  spec.md                      <- 本文件
  src/
    main/
      main.js                  <- Electron 主进程 / 窗口（Lead 负责）
      preload.cjs              <- contextBridge 暴露 window.gptplus（Lead 负责）
    core/
      paths.js                 <- 所有路径常量（A 负责）
      store.js                 <- 用户配置读写 ~/.gptplus/config.json（A 负责）
      catalog.js               <- 生成 model_catalog_json（A 负责）
      codex-config.js          <- 读写 ~/.codex/config.toml（A 负责）
      codex-cli.js             <- Codex CLI 定位
      codex-app-server.js      <- Codex app-server JSON-RPC 客户端
      provider-client.js       <- 拉取 /models、连通性测试（A 负责）
      log-store.js             <- 网关日志 JSONL 持久化 + 启动回放（使用量页数据源）
      context.js               <- createContext() 组装所有模块（Lead 负责）
      ipc.js                   <- registerIpc({ipcMain, ctx, ...})（Lead 负责）
      gateway/
        server.js              <- HTTP 服务器 + 路由（B 负责）
        router.js              <- slug -> provider/model 解析（B 负责）
        responses.js           <- Responses 流式契约（B 负责）
        adapters/openai.js     <- OpenAI 兼容上游（B 负责）
        adapters/responses.js  <- OpenAI Responses 原生上游（透传，B 负责）
        adapters/anthropic.js  <- Anthropic Messages（B 负责，可选）
    renderer/
      index.html
      styles.css               <- C 负责
      app.js                   <- 主控制器/路由（C 负责）
      views/providers.js       <- 独立提供商资源池、凭据操作与配置传输
      views/models.js          <- 三客户端共用的模型分配、默认值与全局排序
      views/usage.js           <- 使用量统计（C 负责）
      views/settings.js        <- 网关、网络、自启动、主题、对等共享与更新
  tools/                       <- 逆向/验证脚本（Lead 负责）
  research/                    <- 桌面端机制调研报告
  scripts/
```

### 3.1 渲染层路由与交互

主路由按顺序为「总览」「提供商」「客户端」「使用量」「插件」；「设置」位于侧栏底部，下方直接提供单击直达的「重启 ChatGPT」和「重启 Orca」按钮。ChatGPT 配置待生效时，仅其重启按钮标红。状态栏显示提供商 → 网关 → 已接通客户端，以及主题、版本和日志；点击版本胶囊可检查更新，并在版本号旁直接显示更新状态。客户端子页 `codex`、`antigravity`、`orca` 使用可按方向键切换的页签；默认 Codex，使用本地界面偏好记录最后一次选择。

独立提供商页集中提供 API Key 掩码、显隐和复制，分发胶囊通过 `setProviderClients` 保存；全窗口拖入加密备份仍打开导入预览。客户端页不嵌套提供商卡片，按运行控制、模型池、本机参数与目录分段。模型行仅显示当前客户端的启用开关，通过 `setModelClients` 接入（同时启用模型）或移出，不会启用已停用的提供商。全局模型启停在提供商页管理（本地用编辑表单，远端用共享模型分组）；客户端模型行保留影响全部分配的删除入口。搜索和仅当前端已启用的过滤不修改配置。默认选择即提交（Codex 用 `setInject`，其它用 `setClientDefaultModel`）；未过滤时拖拽提交全局模型顺序。Codex、Antigravity 与 Orca 各自独立保存客户端级整体上下文容量，不再按单个模型单独设置窗口。

三个内置插件：自定义生图、ChatGPT 用量信息栏、语音输入。设置页统一承载网关、代理、自启动、主题、对等共享、更新与数据位置；使用量保留过滤、53 周热力图和请求明细。渲染层只通过现有 preload API 读写数据；所有外部文本经 `textContent` 或属性写入。

## 4. 用户数据（磁盘契约）

`~/.gptplus/config.json`（`~` = `C:\Users\ailuo`）：

```jsonc
{
  "version": 1,
  "gateway": { "enabled": true, "port": 18120, "host": "127.0.0.1", "token": "<随机32位>" },
  "inject": { "enabled": false, "catalogPath": null, "defaultModel": null },
  "modelOrder": [],
  "providers": [
    {
      "id": "p_xxx",              // 稳定 id
      "name": "梦幻API",
      "api": "openai",             // "openai" | "anthropic"
      "enabled": true,
      "models": [
        { "id": "gpt-6.1-sol", "label": "GPT-6.1 Sol", "enabled": true, "reasoning": true }
      ],
      "secret": {
        "version": 1,
        "ciphertext": "<系统安全存储密文>"
      }
    }
  ]
}
```

提供商的 `baseUrl`、`apiKey`、`headers` 只在应用运行时内存中以明文存在，落盘时通过 Electron `safeStorage` 加密到 `providers[].secret`；`config.json` 不再保存这些字段的明文。旧版本含明文凭据的配置会在首次成功读取后迁移到该格式。若系统安全存储不可用，应用拒绝写入提供商凭据，避免回退到明文保存。

### 4.1 提供商配置传输文件

- 扩展名为 `.gptplus-providers`；外层 JSON 的 `format` 为 `gptplus-provider-config`，`version` 为 `4`。
- 文件本身保持可读取的 JSON，但只保留格式、版本、加密算法、作用域和整体 `payload` 密文；提供商名称、模型列表、Base URL、API Key、请求头、模型顺序和默认模型全部位于 payload 内。
- 导出和导入不要求、不接收、也不保存文件密码；payload 使用应用内置密钥通过 AES-256-GCM 加密，并使用随机 nonce 和认证标签，密文被修改时导入失败。
- 文件使用稳定的应用级密钥，不绑定电脑或 Windows 用户；安装兼容版本的 gpt++ 后可在其他电脑导入。密钥随应用发布，因此该格式主要防止文件被直接查看，不能防止能够分析应用程序的用户取得 API Key。
- 最大文件大小为 2 MiB。点击选择和拖拽都经相同的主进程扩展名、大小、结构、版本、便携密钥和字段校验后生成脱敏预览；一次仅接受一个文件。
- 解密后的完整配置只在主进程导入会话中暂存（5 分钟过期），预览不返回 API Key、Base URL 或请求头。写入前确认新增、自动改名新增、覆盖或跳过；覆盖需要额外确认，目标变化后必须重新预览。
- 只接受当前版本 `4`；旧版系统账户密文、旧版密码文件、旧版整体密文、旧版明文 JSON 和不支持的加密参数直接拒绝，不做兼容迁移。后续版本在未主动修改传输协议时继续兼容 v4。
- 保留本机回环地址的无认证提供商兼容：显式空 API Key 仅允许 localhost、127.0.0.1、::1；缺少字段或远端提供商空 Key 都拒绝。
- 导入用同步内存事务暂存配置和默认模型更新，注入同步成功后只进行一次原子配置落盘。失败保留原提供商配置；注入外部文件恢复失败时单独报告。

安全边界：应用运行时必须解密并使用凭据；拥有当前系统用户的解密能力、设备管理员权限或调试权限的人仍可能获得运行时 API Key。API Key 复制按钮按用户要求保留，仅主动点击时写入剪贴板，这是“不进入剪贴板”规则的明确例外。历史明文备份、系统快照、崩溃转储及剪贴板历史无法由本功能保证擦除；迁移不会删除用户旧备份。运行时 Provider 数据结构和上游请求格式保持不变。

### 4.2 对等共享配置与远端模型

- `sharing.enabled` 与 `remoteSync.enabled` 是独立开关，默认均为 `false`；同步间隔默认 60 分钟，范围 5-1440 分钟。打开自动同步只定时读取已连接对端的 `/peer/v1/models`，不会调用本机上游的 `/models`。首次同步及自动同步关闭时仍可手动执行。
- `sharing.models` 只包含用户勾选的本机 `<providerId>::<modelId>`。共享端还会过滤已停用提供商/模型以及任何远端来源模型，避免再转发和递归。
- `sharing.clients[]` 每项有独立随机客户端 ID、显示名和 SHA-256 bearer token 摘要；明文 token 仅创建时由主进程写入系统剪贴板一次，不返回 renderer、不记录日志，撤销只删除该客户端摘要。接收端连接使用独立的 bearer token 与 URL；它们与本地 `gateway.token` 无关。
- `remoteSync.connections[]` 的 Base URL 与授权 token 仅在内存中解密使用，磁盘通过 Electron `safeStorage` 加密；不提供安全存储时拒绝保存。远端模型及同步状态保存在 `remoteSync.sources[]`，不写回本地 providers。
- 首次发现的远端模型以来源 ID、来源提供商 ID 和原始模型 ID 稳定区分，默认禁用；本机显示名、启用决定和隐藏记录由接收端独立保存。同步成功时缺失模型保留且标记未检测到；失败或不完整响应仅更新连接错误，不改变旧清单。恢复出现时保留本地偏好。删除只在本机隐藏，后续同步不会重新显示，可手动恢复。
- 所有新配置均可缺省读取为以上默认值；旧配置升级不改变既有提供商、模型、启用状态、模型顺序或注入设置。

### 4.3 软件更新检查

- 自动更新不会在应用启动时立即访问网络；启动后等待 20 秒进行首次检查，之后按 `updates.checkIntervalMinutes` 定时检查，默认 60 分钟，范围 5-1440 分钟。
- 自动检查只查询版本，不自动下载或安装；用户点击“立即更新”一次后自动完成下载、目录权限复查、静默安装并重新打开。已下载更新的“继续安装”使用相同权限检查与安装路径，重复点击不会重复启动安装器。安装器收到 `--updated` 时也主动进入静默模式，兼容旧客户端未传 `/S` 的更新。手动打开安装包仍保留目录选择。设置页和状态栏版本胶囊都可立即发起手动检查。
- 发现版本后异步读取对应 GitHub Release，优先从 `## 软件内更新摘要` 或 `## 本次更新` 提取最多 4 条要点，在更新弹窗与设置页展示；“完整更新说明”通过受限 http(s) 外链入口打开。摘要读取失败不阻塞下载，旧 Release 缺少摘要章节时回退到“更新内容”等章节并排除兼容性、验证类内容。
- `updates.checkIntervalMinutes` 持久化到本地配置；修改后立即重排后续定时器。未主动改变调度协议的后续版本继续读取该配置。

`~/.codex/config.toml`：只增量维护 **我们自己的** 段落，其它内容原样保留：

- 顶层 `model`、`model_provider`、`model_catalog_json`
  （**仅在 inject.enabled 时写入；写在第一个 `[table]` 之前**，见 2.1 第 1 条）
- `[model_providers.gptplus]`（仅在 inject.enabled 时写入，`base_url` 跟随 `gateway.port`/`gateway.host`）

写入前必须备份到 `~/.gptplus/backups/config.toml.<时间戳>`，且备份保留最近 10 份。

`~/.gptplus/gateway.log`：追加式 JSONL，一行一条 `ctx.log()` 记录（配置写入提示 +
网关请求日志混在一起，字段与 `gptplus:logs:get` 返回的完全一致）。**这个文件是
使用量页的持久化载体**：启动时由 `log-store.js` 回放最近 `LOG_RING_SIZE`（20000）条，
所以退出重进后统计不再清零。回放时读不了/不该读的行一律跳过——进程被强杀时最后一行
可能是半条 JSON。条目数或文件体积超上限时，在启动阶段原子重写压缩到最近 `LOG_RING_SIZE` 条。

## 5. 模型 slug 规则（关键）

写入目录的 slug 必须能被网关反查回 (provider, model)：

```
<渠道名>__<modelId>
```

例：`梦幻API__gpt-6.1-sol`。渠道名中的空格会规范成 `-`；同名渠道会追加稳定 provider id 以避免冲突。`modelId` 中允许 `.`、`-`、`_`；`__` 为分隔符，解析时按**第一个** `__` 切分。网关仍兼容旧的 `<providerId>__<modelId>` slug。`display_name` 用 `模型label (提供商名)`。

模型整体显示顺序保存在 `modelOrder` 中，元素格式为 `<providerId>::<modelId>`；未记录的新模型自动追加到末尾。目录 `priority`、`context.models()` 和网关 `/v1/models` 均遵循该顺序。删除模型时必须同时移除它在 `modelOrder` 里的键，否则会留下指向不存在模型的陈旧条目。

> 注意：slug 必须避开官方模型名（如 `gpt-5.1-codex`）。客户端会用「slug 是否等于
> 已知官方名」来决定请求的 wire 形状；自定义 slug 走经典形状，这是我们要的。
> 另外注入目录后 `model` 必须等于目录里的某个 slug，否则输入框会显示生疏的原始名。

## 6. 网关契约

- 监听 `http://127.0.0.1:<port>/v1`。
- 认证：若 `gateway.token` 非空，要求 `Authorization: Bearer <token>`；不匹配返回 401。
- 路由：
  - `GET /v1/models` → `{object:"list", data:[{id:<slug>, object:"model", owned_by:<providerName>}]}`
  - `POST /v1/responses` → 见下
  - `GET /healthz` → `{ok:true, providers:<n>, models:<n>}`
- `POST /v1/responses`：
  1. 读 body.model（slug），经 router 解析出 provider + 真实 modelId。
  2. 未知 slug：若形如 `<providerId>__<modelId>` 且 provider 存在则直用；否则 404
     `{"error":{"message":"unknown model <slug>","type":"invalid_request_error"}}`。
  3. 记日志（时间、slug、provider、状态、耗时、token 用量）：网关侧留最近 200 条供
     `getLogs()` 调试，同时回调 `log()` 交给 `context.js` 落盘，见第 4 节 `gateway.log`。
  4. 交给 adapter：把 Responses 请求体转成上游请求；`stream` 为 true 时必须回
     `text/event-stream`，按 Responses 事件流回写。
  5. adapter 按 `provider.api` 三选一：
     - `openai`：转换为 `POST {base}/chat/completions`（绝大多数兼容中转）；
     - `responses`：**透传** `POST {base}/responses`，请求体只改写 model 为真实
       modelId，流式响应逐字节转发（`pipeResponsesSse`）。用于原生支持 Responses
       API 的上游：encrypted reasoning、原生事件序列不经重建；compat 重试跳过；
     - `anthropic`：转换为 Messages API。

### 本地模型请求的故障恢复

- 对 Codex 发往本机提供商的普通模型请求，如果上游临时过载、返回 `502` / `503` / `504`、临时限流或断连，并且尚未向客户端转发输出，网关必须自动退避重试。只有状态、心跳或元数据的 Responses 帧（包括 `response.metadata`）不应阻断安全重试。
- 每个请求最多重试 5 次；从首次可重试失败起，最多等待 2 分钟恢复。这不会缩短首次正常生成或已经恢复转发的响应。遵守上游 `Retry-After`；如果它超出剩余预算，明确失败，不提前重发，也不无限等待。
- 「最近请求」必须显示网关的重试状态；达到上限、客户端取消或已经转发输出而不能安全重放时，网关必须结束请求并记录原因。不得重放已转发的工具调用，也不要把认证失败、无效参数等永久错误当成临时故障。网关的上限不代表 Codex 客户端自身的重试上限。
- 发布前回归检查至少覆盖：连续 `502` 后恢复、开流但只含元数据时过载后恢复、超过重试预算、取消，以及工具调用已经转发后不重放。

### 6.1 对等端协议（peer/v1）

- `GET /peer/v1/models` 与 `POST /peer/v1/responses` 只使用共享端单独发放的 Bearer 授权；不接受 `gateway.token`。权限按客户端 ID 独立撤销。未授权返回 `401 UNAUTHORIZED`，共享关闭返回 `403 SHARING_DISABLED`，未发布模型返回 `404 MODEL_NOT_FOUND`，版本不兼容返回 `426 VERSION_UNSUPPORTED`。
- v1 清单包含 `protocolVersion:1`、`complete:true`、来源 `{id,name,revision,updatedAt}` 及模型 `{id,providerId,modelId,providerName,label,capabilities}`。`id` 固定为 `<providerId>::<modelId>`；能力标记包括 Responses、流式与推理。完整清单不包含 Base URL、API Key、请求头、客户端授权凭据或上游地址。
- 只有结构完整且通过校验的清单才可应用；模型数最多 10,000，清单最多 4 MiB，重复或格式错误条目使整次同步失败。`complete:true` 的空数组表示完整空清单。
- 接收端以来源哈希生成隔离 slug；Responses 请求经本地网关按原始共享 ID 鉴权转发到对应共享端。共享端检查该模型仍被明确发布并启用，然后使用共享端自己的 provider 配置与凭据访问上游。JSON/SSE 均透传；断连和超时通过 AbortSignal 传播。
- 默认网关仍只绑定 `127.0.0.1`。用户可在已加入 tailnet 的机器上手动运行 `tailscale serve --bg <网关端口>`，再把 Serve 显示的 HTTPS 设备地址填入对端连接。需自行启用 Tailscale HTTPS 证书并配置 ACL；不使用 Funnel，应用不安装、登录或改写 Tailscale。

## 7. IPC 契约（主进程 ↔ 渲染层）

`preload.cjs` 通过 `contextBridge` 暴露 `window.gptplus`。所有方法返回 Promise，
失败时 **reject** 一个 `Error`，`error.message` 为可直接展示的中文/英文短句。
所有会改磁盘的方法返回最新状态快照。

```ts
type Provider = {
  id: string; name: string; baseUrl: string; apiKey: string;
  api: 'openai' | 'responses' | 'anthropic'; headers: Record<string,string>; enabled: boolean;
  models: { id: string; label: string; enabled: boolean; reasoning?: boolean }[];
  hasKey?: boolean;            // 只读派生字段，渲染层只用于显示
};

type ProviderInput = Omit<Provider,'id'|'hasKey'> & { id?: string };

type ModelRef = { slug: string; providerId: string; providerName: string; modelId: string;
                  label: string; enabled: boolean; reasoning: boolean };

type Status = {
  providers: number; models: number; gateway: { enabled: boolean; running: boolean;
  port: number; url: string; startedAt: number|null };
  inject: { enabled: boolean; catalogPath: string|null; defaultModel: string|null };
  codex: { configPath: string; catalogPath: string; lastWrite: { at: number; ok: boolean; error?: string }|null };
};

window.gptplus = {
  getStatus(): Promise<Status>;
  listProviders(): Promise<Provider[]>;
  saveProvider(input: ProviderInput): Promise<Provider[]>;
  deleteProvider(id: string): Promise<Provider[]>;
  exportProviderConfig(input: { providerIds?: string[]|null }): Promise<{ canceled: boolean; count?: number }>;
  pickProviderImportFile(): Promise<{ canceled: boolean; fileName?: string; bytes?: Uint8Array }>;
  inspectProviderImport(input: { fileName: string; bytes: Uint8Array }): Promise<{ version: number; size: number; requiresPassword: false; portable: true }>;
  prepareProviderImport(input: { fileName: string; bytes: Uint8Array }): Promise<{ sessionId: string; preview: object }>;
  applyProviderImport(input: { sessionId: string; decisions: { sourceId: string; action: 'add'|'overwrite'|'skip' }[]; overwriteConfirmed?: boolean }): Promise<{ providers: Provider[]; counts: object; status: Status }>;
  cancelProviderImport(sessionId: string): Promise<{ canceled: boolean }>;
  testProvider(id: string): Promise<{ ok: boolean; status?: number; latencyMs: number; error?: string }>;
  testProviderModels(patch: { providerId: string; modelIds: string[] }): Promise<{
    ok: boolean; results: { modelId: string; ok: boolean; status?: number; latencyMs: number; error?: string }[]; error?: string
  }>;
  fetchRemoteModels(id: string): Promise<{ ok: boolean; models: {id:string;label:string}[]; error?: string }>;

  getPeerState(): Promise<object>;                 // 仅返回脱敏共享、连接和来源快照
  setSharing(patch: { enabled?: boolean; name?: string; models?: {providerId:string;modelId:string}[] }): Promise<object>;
  addSharingClient(patch: { name?: string }): Promise<{ id:string; name:string; copied:boolean; state:object }>;
  revokeSharingClient(id: string): Promise<object>;
  setRemoteSync(patch: { enabled?:boolean; intervalMinutes?:number }): Promise<object>;
  saveRemoteConnection(patch: { id?:string; name?:string; baseUrl:string }): Promise<object>; // 授权 token 从主进程系统剪贴板读取
  setRemoteConnectionEnabled(patch: { id:string; enabled:boolean }): Promise<object>;
  deleteRemoteConnection(id:string): Promise<object>;
  syncRemoteNow(id:string): Promise<object>;
  setRemoteModelEnabled(patch: { providerId:string; modelId:string; enabled:boolean }): Promise<Status>;
  deleteRemoteModel(patch: { providerId:string; modelId:string }): Promise<Status>; // 本机隐藏
  restoreRemoteModel(patch: { providerId:string; modelId:string }): Promise<Status>;
  setRemoteModelLabel(patch: { providerId:string; modelId:string; label:string }): Promise<Status>;

  getUpdateState(): Promise<{ enabled: boolean; status: string; checkIntervalMinutes: number; initialCheckDelaySeconds: 20 }>;
  checkForUpdates(): Promise<object>;                 // 用户手动立即检查
  setUpdateCheckInterval(patch: { checkIntervalMinutes: number }): Promise<object>;

  listModels(): Promise<ModelRef[]>;                    // 全部 provider 的全部模型（渠道名 slug 化，按 modelOrder）
  setModelEnabled(patch: { providerId: string; modelId: string; enabled: boolean }): Promise<Status>;
  deleteModel(patch: { providerId: string; modelId: string }): Promise<Status>;
                                                        // 删除单个模型：同步清掉 modelOrder 中的键与失效的默认模型；
                                                        // 若删掉最后一个启用模型，自动关闭注入并还原官方模型
  moveModel(patch: { providerId: string; modelId: string; direction: 'up'|'down' }): Promise<Status>;
  getGateway(): Promise<{ enabled: boolean; running: boolean; port: number; url: string;
                          modelBase: string; token: string }>;
  setGateway(patch: { enabled?: boolean; port?: number }): Promise<Status>;
  probeGateway(): Promise<{ ok: boolean; latencyMs: number; error?: string }>;

  getInject(): Promise<{ enabled: boolean; catalogPath: string|null; defaultModel: string|null }>;
  setInject(patch: { enabled?: boolean; defaultModel?: string|null }): Promise<Status>;
                                        // 并默认选中；gptplus:chatgpt:relaunch 前会强制重写目录
  openCodexFolder(): Promise<{ ok: boolean; error?: string }>;
  openCodexConfig(): Promise<{ ok: boolean; error?: string }>;  // 用系统默认编辑器打开 config.toml

  getAgyStatus(): Promise<{ configDir: string; installed: boolean; executable?: string; version?: string|null; running?: boolean; error?: string }>;
  openAgyFolder(): Promise<{ ok: boolean; path: string; error?: string }>;  // 优先 ~/.gemini/antigravity-cli
  setAgyContextWindow(patch: { client?: 'antigravity'|'orca'; modelKey: string; windowTokens: number|null }): Promise<Status>;

  onStatus(cb: (s: Status) => void): () => void;        // 返回取消订阅函数
  onLog(cb: (entry: LogEntry) => void): () => void;
};
```

`LogEntry = { at: number; level: 'info'|'warn'|'error'; msg: string;
               providerId?: string; model?: string; status?: number; ms?: number }`

## 8. 模块接口（core 层，CommonJS，无 Electron 依赖以方便单测）

所有 core 模块都必须是**纯 Node CommonJS**，不 `require('electron')`，可被 `node --test` 直接测试。

```js
// src/core/paths.js
module.exports = {
  HOME,                    // C:\Users\ailuo
  APP_DIR,                 // ~/.gptplus
  CONFIG_PATH,             // ~/.gptplus/config.json
  BACKUP_DIR,              // ~/.gptplus/backups
  CODEX_HOME,              // ~/.codex （支持 $CODEX_HOME 覆盖）
  CODEX_CONFIG_PATH,       // ~/.codex/config.toml
  CATALOG_PATH,            // ~/.gptplus/model-catalog.json
  LOG_PATH,                // ~/.gptplus/gateway.log
  ensureDirs(),            // 建目录，幂等
};

// src/core/store.js
createStore({ configPath, secretStorage? }) => {
  load(): Config                       // 缺失/损坏时返回默认值并备份损坏文件
  get(): Config                        // 内存快照（深拷贝）
  save(cfg): Config
  update(fn): Config                   // fn(draft) 就地修改
  transaction(cfg, apply): any         // 同步暂存；apply 成功后一次落盘，失败恢复内存与原文件
  providers(): Provider[]
  getProvider(id): Provider | undefined
  upsertProvider(input): Provider      // 无 id 时生成 p_<8位>
  removeProvider(id): boolean
  newGatewayToken(): string
}

// src/core/catalog.js
createCatalog({ store, paths }) => {
  buildEntries(): { slug, entry }[]    // 生成目录模型条目（含必填字段与 base_instructions）
  buildCatalogJson(): object           // { models: [...] } 可直接 JSON.stringify 落盘
  writeCatalog(): { path, count, bytes }
  seedBaseInstructions(): string       // 优先从 ~/.codex/models_cache.json 取 gpt-5.5 的
                                       // base_instructions；失败时用内置精简版
  slugify(providerId, modelId, providerName?): string // `${providerName || providerId}__${modelId}`
  slugForProvider(provider, modelId, providers?): string // 生成最终渠道名 slug
  parseSlug(slug): { providerId, modelId } | null   // providerId 字段表示左侧渠道 key，按第一个 '__' 切分
}

// src/core/codex-config.js
createCodexConfig({ store, catalog, paths }) => {
  readText(): string                   // 不存在返回 ''
  backup(): string                     // 返回备份文件路径，保留最近 10 份
  applyInjection({ enabled, catalogPath, defaultModel }): { changed, backupPath }
                                       // 只增删我们自己的键/段，其它内容逐字保留
  isInjected(): boolean
}

// src/core/provider-client.js
createProviderClient({ store }) => {
  testProvider(id): Promise<{ ok, status, latencyMs, error }>       // GET {baseUrl}/models
  testProviderModels(id, modelIds): Promise<{ ok, results }>        // 按渠道协议逐模型发送最小生成请求，记录各自状态与延时
  fetchRemoteModels(id): Promise<{ ok, models: [{id,label}], error }>
}

// src/core/log-store.js
createLogStore({ logPath, maxEntries = LOG_RING_SIZE, maxBytes = 8 * 1024 * 1024 }) => {
  load(): LogEntry[]        // 回放磁盘历史（时间升序），首次运行/读失败返回 []；超上限时压缩文件
  append(entry): entry      // 入环 + 落盘一行 JSONL，环满丢最旧
  all(): LogEntry[]         // 浅拷贝，context.logs() 用它
}
```

`getStatus()` 的形状见第 7 节 `Status`；`ctx.status()` 由 Lead 在 `context.js` 里实现。

```js
// src/core/gateway/server.js
createGateway({ store, paths, log }) => {
  start({ port, host, token }): Promise<{ port, url }>
  stop(): Promise<void>
  stopSync(): void
  getState(): { running, port, host, url, startedAt }
  autoStart(): Promise<void>              // 读 store.gateway，enabled 且端口可用则启动
  probe(): Promise<{ ok, latencyMs, error }>   // 自测 GET /healthz
  on(event, cb): () => void                // 事件: 'log' -> LogEntry
}
```

`log(entry)` 由 `context.js` 传入，形如
`log({ level, msg, providerId?, model?, status?, ms? })`，缺 `at` 时由 context 补。

## 9. 分工与写入范围

| 模块 | 文件（写入范围） | 负责人 |
|---|---|---|
| 骨架/主进程/契约/最终验证 | `src/main/**`, `spec.md`, `tools/**`, `probe/**` | Lead |
| core（配置/目录/Codex 注入/IPC） | `src/core/!(gateway)/**` | A |
| gateway（HTTP/路由/适配器） | `src/core/gateway/**` | B |
| 渲染层（UI/CSS/交互） | `src/renderer/**` | C |

禁止改动范围外文件；跨模块问题通过消息沟通，不改别人的文件。

## 10. 自定义生图插件（2026-11-04）

- 插件 id 为 `custom-imagegen`，默认未安装、未启用。配置：`{baseUrl, apiKey, model, preferDefault, resolution, aspectRatio, quality, background}`；公开插件状态使用 `hasKey` 代替 `apiKey`，包括插件事件中的 before。空白 Key 更新保留已有密钥。
- `plugins["custom-imagegen"].config` 的 URL/Key 通过现有 `safeStorage` 加密到 `secret`，禁止无安全存储时回退明文。仅技能定位文件记录 gpt++ 配置的绝对路径，不包含凭据。
- 认证且仅本机的 `POST /gptplus/images/generations` 接受 `{prompt, n?:1..4, size?, resolution?, aspectRatio?, quality?, background?}`，拒绝调用者传入 URL、Key 或模型；返回 `{model,data:[{b64_json,format}]}`。不接受浏览器 Origin 或对等端令牌。执行超时 180 秒、上游 JSON 响应上限 64 MiB、单图上限 24 MiB；执行脚本允许最多四张图编码后的 129 MiB 网关响应，不跟随重定向或隐式回退。PNG/JPEG/WebP 图片 URL 下载不携带 API Key。
- 生成参数默认 `resolution="1K"`、`aspectRatio="1:1"`、`quality="auto"`、`background="auto"`；resolution 支持 1K/2K/4K，分别以长边 1024/2048/4096 px 按选定比例计算 `size`。比例支持 1:1、4:3、3:4、16:9、9:16；quality 为 low/medium/high/auto，background 为 auto/opaque/transparent；透明背景固定 `output_format="png"`。调用者可以单次覆盖生成参数，不可覆盖路由参数；未传入的字段沿用插件保存值。generate 不持久化参数、不维护任何会话级参数状态；下一次请求及并发请求重新从保存值合并其独立的本次参数。技能不得从前次生成继承临时参数，除非当前请求明确要求复用。参数与实际模型不兼容时由服务返回错误，不降低分辨率或更换参数。
- `image-generation.js` 暴露 `createImageGeneration({plugins,fetchImpl?,timeoutMs?}) => {generate,verify}`；两者共用受限响应读取、图片校验、超时和代理配置。generate 仍要求插件启用并只读取已保存配置；verify(config) 只供配置页 IPC 使用，不要求启用插件或启动网关，不修改插件或技能状态。`imagegen-skill.js` 暴露 `createImagegenSkill({codexHome,configPath,appConfigPath,backup}) => {sync({enabled,preferDefault}),status()}`；sync 的返回值含 changed、backupPath（有变更时）和 rollback。
- 启用、停用、卸载及启用期间修改配置，经 IPC 同步技能与配置后持久化插件状态；状态保存失败回退本次技能和 Codex 配置写入。专用目录中已有外部修改时拒绝覆盖，配置块有内容校验。停用保留禁用的专用技能条目与插件服务配置。
- preload 暴露 `verifyImagePlugin(config)`，对应 `gptplus:plugin:image:verify`；仅用户明确点击付费验证入口时，使用当前表单草稿的 URL、Key、模型、resolution/aspectRatio/quality/background 直接生成一张图；无需先保存或启用，Key 留空时仅复用已保存 Key，不回退到已保存地址、模型或生成参数。返回 `{ok,baseUrl,model,count,formats,at}`，不向渲染层返回图片数据或密钥。验证不落盘、不改技能设置或启用状态；等待期间修改表单时提示重新验证，不覆盖新填写的地址。验证与保存共用 Images URL 归一化：沿用提供商的协议和 `/v1` 补齐规则，保留已有版本段和完整 `/images/generations` 端点。
- 默认优先只通过受支持的 `[[skills.config]]` 条目停用已知内置 `imagegen/SKILL.md`。状态字段 `automaticSelectionGuaranteed` 恒为 false，不能将配置成功等同于模型自动选择、底层工具关闭或真实提供商调用已验证。启用/停用和默认优先设置变更需要客户端重启、新对话生效。
## 11. 中转站余额插件（2026-11-06）

- 内置插件 id 为 `provider-balance`，默认未安装、未启用。规范化配置：`{providers:[{providerId,adapter}],refreshIntervalSeconds}`；adapter 只接受 `sub2api` / `newapi`，刷新间隔是 10–86400 秒整数，默认 60 秒。配置仅存 providerId、adapter 与间隔，不复制凭据。显式保存时未知 providerId 会被过滤；重复 providerId 只保留首项。
- ChatGPT 圆环通过当前可见模型选择器 React 组件的精确 `props.model` slug 与本机 catalog slug 反查 providerId；不以显示名或最后一次请求猜测。客户端 DOM/React 信号变化、slug 不唯一或没有映射时 fail closed，显示红色 `!`。该信号不是 ChatGPT 公开 DOM API，必须由运行时检查和合成 fixture 防止错误上游被显示。
- Sub2API 固定请求 `GET {base}/v1/usage`。额度受限响应使用 `quota.remaining` / `quota.unit`、累计额度使用 `quota.used`；非额度受限响应使用 `remaining` / `balance` / `unit`，订阅和钱包保持各自账务范围。只有 `usage.total.actual_cost` 或额度 `used` 字段提供累计用量基线；仅有余额时差值属于净余额减少，不称为精确消费。
- New API 固定请求 `GET {base}/api/usage/token/`，并可请求同一部署下公开 `GET {base}/api/status` 读取 `quota_per_unit`、`quota_display_type`、汇率和自定义币种符号。令牌响应使用 `data.total_available`、`data.total_used`、`data.unlimited_quota`；用户额度（若允许查询）优先显示 `user_quota.total_available`。只有设置返回有效、可精确表示的比例时才换算；否则保留「额度」原始单位，不将 token quota 误标成货币。
- Base URL 保留自托管前缀，仅移除最后的版本段后拼固定路由；不接受 renderer 提交 URL、HTTP 方法、Key 或 adapter 作为余额请求输入。网络层使用主进程已保存凭据和系统代理、AbortSignal 超时与响应大小限制；错误正文不向页面回传。页面和 IPC 展示快照均不包含 API Key、Authorization、用户自定义密钥、响应体或用于基线身份的凭据摘要。
- 精确十进制差额采用 BigInt 系数/小数位计算。每个 provider / 凭据 / adapter / 账务范围单独建立运行时基线；首次快照、充值、累计值回退、单位/币种/账户范围变化或 Key / Base URL 变化均不产出消费提示。仅当前模型上游自动轮询；余额详情首次打开时查询其他已关联提供商一次。
- 成功快照中可信累计消耗显示红色负数，提示位于根级 viewport overlay 中圆环正上方，约 2 秒淡出；余额数值只为实际变化的数位建立约 400ms 滚动过渡。`prefers-reduced-motion` 下直接显示数值。
- 余额桥接、固定只读 API 客户端与页面 UI 独立于用量信息栏插件；各自启停，不影响语音输入。停止插件会清轮询、挂起请求、页面脚本和观察器。页面展示缓存按 providerId 保存最后一次成功读取的余额、币种、单位、时间和展示名称；当前提供商尚未返回、请求失败或限流时优先显示该缓存并标记 `stale`，从不使用其他 providerId 的缓存顶替。该缓存不含凭据或上游响应，可通过重新注入恢复；主进程消费差额基线仍只在内存中，应用重启后重新建立。该余额/用量是 API Key 范围，而非单模型或单会话统计。
- 页面默认锚定左侧 `data-app-navigation-rail` 底部的个人资料/设置按钮上方，显示 4px 圆环。用户拖动后的视口坐标保存在页面 localStorage，双击清除并恢复锚定默认位置；拖动范围始终限制在 ChatGPT visualViewport 内。金额展示最多两位小数；小于 0.01 的非零金额显示 `<0.01`。鼠标悬浮圆环时弹出详情，移开时收起；详情展示中转站名、余额、累计消耗值和最近一次消耗量。取得可信累计消耗值时按 `1 - 消耗值 / (消耗值 + 余额)` 绘制剩余比例；20% 及以上绿色，低于 20% 黄色，低于 5% 红色。消耗值缺失或单位不一致时保持普通圆环，不绘制虚构进度。红色消费提示的完整矩形始终位于 visualViewport 内，四边至少留 8px。
