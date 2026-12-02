# MotionWeave Studio

一个在本机运行的中文动效剪辑工作台。右侧对话、左侧检查器和时间轴修改的是同一份工程；同一组帧时码可以交给 Editroom、OpenFilm 或 HyperFrames 渲染。内置演示工程使用本项目生成的光带素材，可以直接拖动、改字、调整弹出曲线并导出。

![在真实工程对话中引用素材、提取画面并修改时间轴](docs/assistant.png)

## 启动

需要 Node.js 22.13 或更高版本、FFmpeg（含 ffprobe）以及 zip、unzip。macOS 已做浏览器及三个后端的实际导出验证。项目源码可在其他平台检出；Mac 原生渲染依赖 Apple 框架。

```sh
git clone https://github.com/bin38/MotionWeave-Studio.git
cd MotionWeave-Studio
npm ci --ignore-scripts
npm run browser:install
npm start
```

打开终端显示的本机地址，默认是 [127.0.0.1:4317](http://127.0.0.1:4317)。首次打开会生成「编织光谱」。按 ⌘K（Windows/Linux 为 Ctrl+K）可查找剪辑、调色、示波器、关键帧、分镜和原生工作区等入口。播放后选中第二段文字，在对话中输入「把选中片段提前 4 帧」或「把峰值改为 135%」。拖动、修剪、修改文字、撤销及重做会保存到本地。

## 做一段跟随口播的关键词动效

将口播放到 A1，选中片段，在属性面板导入逐字时间表。时间表以源素材的整数帧记时。白色整行、金色单字和弹出的关键词分布在独立轨道，可继续改字、改颜色、移动或调整峰值。拖动源口播时，绑定字幕会一起移动，并保留手工调整过的相对偏移。一次撤销可撤回整批导入。以下是一份 24 fps、2 秒时间表：

```json
{
  "fps": 24, "frames": 48,
  "lines": [{
    "text": "定格", "start": 12, "end": 36,
    "chars": [
      {"text": "定", "index": 0, "start": 12, "end": 24},
      {"text": "格", "index": 1, "start": 24, "end": 36}
    ]
  }],
  "keywords": [{"text": "定格", "start": 12}]
}
```

画布支持横屏、竖屏、方形和自定义偶数尺寸，帧率支持 24、25、30、48、50、60 fps。非空工程切换帧率按秒重新量化切点，无法表示的短片段会提示调整。支持 V1–V8 和 A1–A4。

## 统一工作区

- **剪辑。** 拖边修剪、按播放头分割、复制、波纹删除、闭合间隙、轨道锁、静音/独听、画面隐藏与音画联移。标记可以命名、着色、跳转，入出点可以限定交付区间。
- **动效与分镜。** 在画面中点选并拖动文字。可编辑字体、描边、阴影，以及位置、缩放、旋转和透明度的多关键帧，缓动支持线性、平滑和保持。分镜卡保存镜头顺序、时长、文稿和素材，组片会追加到时间轴，支持整批撤销。
- **素材处理。** 固定和曲线变速、倒放、定格、音频分离、调色、LUT、响度标准化、淡入淡出、键色换底、局部模糊、几何遮罩、投影和相邻转场均生成独立素材。原文件和处理配方保留。变速会随速移调；遮罩与投影合成到指定底色。选中媒体可查看源帧的亮度波形、RGB 直方图和色度矢量图，或把检测到的镜头变化、音频停顿添加为标记。
- **对话配音。** 输入 `/配音 要朗读的文字`，即可在本机生成 WAV 并放入音轨。Mac 使用系统语音，其他平台需要安装 espeak-ng。

## 原生工作区与完整工程

从统一工作台创建独立的 OpenFilm、OpenMotion 或 Editroom 源工程副本。再次打开会继续上次原生编辑。两个浏览器 Studio 可按原生安全策略内嵌，也能单独打开；Editroom 使用 Mac 原生窗口。各副本使用独立的工作目录和运行配置。OpenFilm 这里启动的是官方浏览器 Studio。0.5.2 发布版桌面程序会注册系统协议并使用发布版用户目录，工作台没有自动接管其账号或单实例；桌面专属功能需从官方桌面版手动打开原工程。已有完整 OpenMotion 安装时，可用 `MOTIONWEAVE_OPENMOTION_ROOT` 指定其构建目录。

主界面的源码面板可查看、修改、按内容哈希校验保存和恢复镜头文件。AI 建议先成为未保存的草稿。编辑后的源码可以重新渲染回素材库，也可回传原软件导出的媒体。再次回传保留素材 ID 和剪点。受支持的 Editroom 编辑还可反导为独立可编辑工程。无法准确表示的原生效果会提示保留源工程。

导出 **MotionWeave 完整工程包** 会保存统一时间轴、素材、分镜、标记、曲线、派生配方及托管的原生源码。恢复后的原生代码需经过复核、手动信任才能打开或渲染。账户设置、聊天、Skills 与助手凭证不随包迁移。镜头文件中由作者主动写入的内容属于源码归档。

固定版本的目录可搜索 1,182 项，其中 4 项能直接生成完整可编辑模板工程。参考视频、组件和模板分开呈现。生成面板读取独立 OpenMotion 工作区的图像、视频与音频模型，支持提交、取消和导入已完成的媒体。使用云端模型前，需要在这个副本的官方 Studio 中配置相应服务。

## 一份工程，三种输出

| 后端 | 工作台提供的输出 | 运行条件 |
|---|---|---|
| OpenFilm | 含 film.html、可编辑镜头和素材的 ZIP，或 H.264 MP4 | 默认安装固定版 openfilm 0.5.2，浏览器独立安装到本仓库 |
| OpenMotion / HyperFrames | 原生 HTML 合成、GSAP 动效和素材的 ZIP，或 H.264 MP4 | 导出工程无需另装引擎；MP4 需本地兼容的 HyperFrames CLI |
| Editroom | .room 多轨工程、在本机 Editroom 中打开，或独立原生 MP4 渲染 | 工程打包无需 macOS；原生 MP4 需 macOS、Xcode 26.x 和本地构建的 helper |

另外支持剪映和 CapCut 草稿、FCPXML、Premiere XML、WAV/MP3/M4A、GIF、海报与静帧、PDF/PPTX、ProRes 4444、HEVC、SRT 和 VTT。支持的标题和关键帧可保留为剪映/CapCut 原生文本；复杂网页内容在部分格式中会转成媒体。详见[上游功能与待验边界](docs/upstream-coverage.md)和[验收记录](docs/acceptance.md)。

Git 子模块固定了三个上游版本。仅运行基础工作台无需初始化这些参考仓库。构建原生后端前，从仓库根目录执行：

```sh
GIT_LFS_SKIP_SMUDGE=1 git -c filter.lfs.process= -c filter.lfs.smudge= -c filter.lfs.required=false submodule update --init --depth 1
npm run native:build
```

原生入口会从固定的 Editroom 源码构建独立命令行程序到 `.motionweave-tools/`。它在私有临时目录解码本工程生成的 .room，使用 Editroom 的 CompositionBuilder、TimelineCompositor 和 Exporter，无需启动 GUI 或连接你的 Codex。处理范围是工作台生成的时间轴与 AVFoundation 可解码的媒体。

已经使用 OpenMotion 的用户，可以将 **HyperFrames 0.9.7** 的命令行入口传给工作台。路径示例中的目录需要替换成本机实际位置：

```sh
MOTIONWEAVE_HYPERFRAMES_BIN="/path/to/openmotion/node_modules/hyperframes/bin/hyperframes.mjs" \
MOTIONWEAVE_CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm start
```

所有工程 ZIP 都包含 `motionweave.json` 和媒体。在工作台选择「恢复工程」，会创建一个新的本地工程，保留导出时快照的片段、裁切和曲线。外部编辑器随后对 HTML 或 .room 做的任意修改不会自动转回这个快照。

## 复用既有原生工程

保留原工程作为可编辑源，在原软件中导出一段视频，通过 CLI 指定源入口及成片文件。它识别 OpenFilm 的 film.html、OpenMotion 的 HyperFrames index.html 和 Editroom 的 .room，只把明确选择的媒体及来源基本名称送进本机工作台。工程 ID 可在工作台网址的 project 参数或 `/api/projects` 中查看。

```sh
npm run link:native -- --project <工作台工程ID> --source "/path/to/原工程" --media "/path/to/成片.mp4" --start 0
npm run link:native -- --project <工作台工程ID> --source "/path/to/原工程" --media "/path/to/更新版.mp4" --asset <上次返回的素材ID>
```

原位替换保留素材 ID、片段位置和裁切，对当前工程及撤销历史中超出新素材时长的引用会报错。对于任意外部 HTML，这条路径保留原软件的编辑能力，工作台时间轴中使用其渲染结果。

## 对话和 Skills 隔离

### 从一条消息开始剪片

把参考图、音视频、交付文稿或字幕文件拖进右侧输入框。可以直接粘贴截图或长文，用 `@` 引用已有资料、素材和时间轴片段。单条消息可选 8 份文件，先上传到工程自己的资料库，点「发送」才交给当前通道处理。消息保留引用、执行回执、可预览或下载的输出，刷新页面可以继续看正在运行的任务。

例如，同时附上视频和文稿后，给 Codex CLI 发「用这个视频作背景，按文稿的时间和颜色加标题，最后导出原生 MP4」。助手可以请求真实取帧或转写结果，再决定怎么剪。工作台校验完整计划并写到当前时间轴，这一轮编辑可整体撤销。

| 通道 | 怎样使用 |
|---|---|
| Codex CLI | 本机安装经验证的 Codex CLI 0.171+。使用有效的本机文件登录，或显式提供 `MOTIONWEAVE_CODEX_API_KEY`。可通过 `MOTIONWEAVE_CODEX_BIN` 指定可信程序的绝对路径。 |
| Claude Code | 需要支持安全模式和禁用工具的版本，以及专用 `MOTIONWEAVE_CLAUDE_API_KEY` 或 `MOTIONWEAVE_CLAUDE_OAUTH_TOKEN`。可选 `MOTIONWEAVE_CLAUDE_BIN`。可用性由本机检测。 |
| 自定义模型 | 设置 `MOTIONWEAVE_MODEL_URL`、`MOTIONWEAVE_MODEL` 及可选 `MOTIONWEAVE_MODEL_KEY`。地址须为兼容 Chat Completions 的 HTTPS 接口，本机也支持 HTTP。含图片的请求需要视觉模型。 |
| 本机工具 | 离线中文编辑、媒体探测、精确取帧、字幕导入、Whisper 语音转写和成片导出。无需模型 Key。 |

聊天中的 `/探测`、`/取帧 1`、`/转写` 和 `/导出 原生` 直接运行本机工具。取帧生成 JPEG；转写生成带句子时码的 SRT。接着发「把刚才的转写结果放到时间轴」，可把字幕变成可编辑片段。已附的 SRT/VTT 可以直接发「把字幕放到时间轴」。已有逐字时间表仍可逐字生成高亮；常规 Whisper 句子时码不会伪装成精确逐字对齐。

支持 JPEG/PNG/WebP、MP4/MOV/WebM、WAV/MP3/M4A/FLAC/OGG、纯文本/Markdown/SRT/VTT/CSV/TSV/JSON，以及 PDF/DOCX/PPTX/XLSX。视频取带秒数的抽样帧，音频提供时长、波形和按需转写；参考输入有尺寸、时长、页数及文本预算。Office 解析需要 Python 3，macOS PDF 使用系统 PDFKit，Linux PDF 使用 Poppler。媒体读取需支持 `fd` 输入协议的 FFmpeg/ffprobe。可选的离线转写使用 `whisper-cli` 和项目私有模型：

```sh
# macOS 若尚未安装：brew install whisper-cpp
npm run speech:install
```

安装脚本下载并校验 [Whisper 多语言 base Q5 模型](https://huggingface.co/ggerganov/whisper.cpp)。也可用 `MOTIONWEAVE_WHISPER_MODEL` 指定已安装的 ggml 模型，用 `MOTIONWEAVE_WHISPER_BIN` 指定程序路径。

**数据边界。** 本地运行 CLI 表示由本机进程连接你的账号；推理可能发生在对应服务端。所选通道会收到当前工程必要的编辑上下文、聊天记录、选定的文稿摘录和抽样画面。显式引用的附件先保存在本机；`/取帧`、`/转写` 等本机命令不调用云模型。CLI 使用隔离会话、无外部 MCP/可执行工具；模型提出的取帧、转写、渲染与时间轴操作由工作台按工程验证和执行。资料架不将上传的 Markdown 注册为技能。

每个工程独立保存技能定义、启用清单和聊天记录。新工程的技能默认关闭。支持两种显式导入方式：

- JSON 声明式技能可以组合有限的时间轴编辑动作。导入后在本项目启用，再输入触发词。编辑动作接受与人工操作相同的校验，可作为一步撤销。
- Markdown 指令技能从用户选择的单个文件读取 name、description 和正文。启用后在聊天中输入「使用 技能名：任务」，配置的模型才会收到此技能正文。不会查找 references、运行代码块或自动加载同目录的其他文件。

工作台不扫描全局 Codex/Claude Skills、插件目录或 upstream 下的 Skills。渲染子进程使用白名单环境和临时 HOME；渲染器没有继承模型 API 密钥。工程交换 ZIP 不携带技能、聊天、密钥或个人绝对媒体路径。隔离针对工作台的发现、上下文和调用范围；本机单用户服务没有多租户认证，也不将用户自行配置的第三方二进制限制在操作系统沙箱内。

## 数据、验证与许可

`.motionweave/` 存储媒体、工程、对话、导出和浏览器缓存，已排除于 Git。设置 `MOTIONWEAVE_DATA` 可以另选工程库。服务只监听 IPv4 回环地址；同一个库一次由一个实例写入。修订号冲突会拒绝旧请求，防止两个浏览器标签彼此覆盖。

```sh
npm test
# 可选：安装工作台浏览器后做真实聊天交互测试
npm run check:composer
npm run check:editor
npm run check:creative
npm run check:media-ui
```

测试覆盖时间轴、撤销、并发写入、模型协议、项目技能、媒体替换、三类工程交换和渲染器隔离。本地已安装原生 helper 时会运行实际原生导出测试。媒体解码和字体栅格化会随平台与编码器变化，不同后端的像素、字形和体积可能略有差异。

MotionWeave Studio 原创部分采用 [Apache-2.0](LICENSE)。上游和第三方组件保留各自许可，见 [NOTICE](NOTICE)。演示素材的生成程序位于 [scripts/make-demo.mjs](scripts/make-demo.mjs)。
