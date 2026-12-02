# MotionWeave Studio

一个在本机运行的中文动效剪辑工作台。右侧对话、左侧检查器和时间轴修改的是同一份工程；同一组帧时码可以交给 Editroom、OpenFilm 或 HyperFrames 渲染。内置演示工程使用本项目生成的光带素材，可以直接拖动、改字、调整弹出曲线并导出。

![含素材、预览、时间轴和内置对话的真实工作台](docs/studio.png)

## 启动

需要 Node.js 22.13 或更高版本、FFmpeg（含 ffprobe）以及 zip、unzip。macOS 已做浏览器及三个后端的实际导出验证。项目源码可在其他平台检出；Mac 原生渲染依赖 Apple 框架。

```sh
git clone https://github.com/bin38/MotionWeave-Studio.git
cd MotionWeave-Studio
npm ci --ignore-scripts
npm run browser:install
npm start
```

打开终端显示的本机地址，默认是 [127.0.0.1:4317](http://127.0.0.1:4317)。首次打开会生成「编织光谱」。播放后选中第二段文字，在对话中输入「把选中片段提前 4 帧」或「把峰值改为 135%」。拖动、修剪、修改文字、撤销及重做会保存到本地。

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

当前画布为 1280×720、24 fps，支持 V1–V8 和 A1–A4。时间表由你提供；工作台负责同步与合成。左裁切遇到正在进行的弹词曲线时会提示调整剪点。大型调色工具、复杂第三方脚本和任意原生工程的双向语义转换不在本版支持范围内。

## 一份工程，三种输出

| 后端 | 工作台提供的输出 | 运行条件 |
|---|---|---|
| OpenFilm | 含 film.html、可编辑镜头和素材的 ZIP，或 H.264 MP4 | 默认安装固定版 openfilm 0.5.2，浏览器独立安装到本仓库 |
| OpenMotion / HyperFrames | 原生 HTML 合成、GSAP 动效和素材的 ZIP，或 H.264 MP4 | 导出工程无需另装引擎；MP4 需本地兼容的 HyperFrames CLI |
| Editroom | .room 多轨工程、在本机 Editroom 中打开，或独立原生 MP4 渲染 | 工程打包无需 macOS；原生 MP4 需 macOS、Xcode 26.x 和本地构建的 helper |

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

开箱可用的是离线中文编辑指令。需要开放式对话时，为服务进程设置与 Chat Completions 兼容的模型地址、模型名及可选密钥。云端模型会收到当前工程的必要时间轴、素材名称和最近对话。服务端校验模型返回的编辑操作，整批成功才保存；普通请求不会上传素材文件。

```sh
export MOTIONWEAVE_MODEL_URL="http://127.0.0.1:11434/v1/chat/completions"
export MOTIONWEAVE_MODEL="你的模型名"
# 使用云端服务时在自己的终端环境中提供 MOTIONWEAVE_MODEL_KEY
npm start
```

每个工程独立保存技能定义、启用清单和聊天记录。新工程的技能默认关闭。支持两种显式导入方式：

- JSON 声明式技能可以组合有限的时间轴编辑动作。导入后在本项目启用，再输入触发词。编辑动作接受与人工操作相同的校验，可作为一步撤销。
- Markdown 指令技能从用户选择的单个文件读取 name、description 和正文。启用后在聊天中输入「使用 技能名：任务」，配置的模型才会收到此技能正文。不会查找 references、运行代码块或自动加载同目录的其他文件。

工作台不扫描全局 Codex/Claude Skills、插件目录或 upstream 下的 Skills。渲染子进程使用白名单环境和临时 HOME；渲染器没有继承模型 API 密钥。工程交换 ZIP 不携带技能、聊天、密钥或个人绝对媒体路径。隔离针对工作台的发现、上下文和调用范围；本机单用户服务没有多租户认证，也不将用户自行配置的第三方二进制限制在操作系统沙箱内。

## 数据、验证与许可

`.motionweave/` 存储媒体、工程、对话、导出和浏览器缓存，已排除于 Git。设置 `MOTIONWEAVE_DATA` 可以另选工程库。服务只监听 IPv4 回环地址；同一个库一次由一个实例写入。修订号冲突会拒绝旧请求，防止两个浏览器标签彼此覆盖。

```sh
npm test
```

测试覆盖时间轴、撤销、并发写入、模型协议、项目技能、媒体替换、三类工程交换和渲染器隔离。本地已安装原生 helper 时会运行实际原生导出测试。媒体解码和字体栅格化会随平台与编码器变化，不同后端的像素、字形和体积可能略有差异。

MotionWeave Studio 原创部分采用 [Apache-2.0](LICENSE)。上游和第三方组件保留各自许可，见 [NOTICE](NOTICE)。演示素材的生成程序位于 [scripts/make-demo.mjs](scripts/make-demo.mjs)。
